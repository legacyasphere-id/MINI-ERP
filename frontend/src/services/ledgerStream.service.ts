import { apiClient } from './api';

export type ErpLedgerEventType = 'po.received' | 'inventory.cogs_posted';

export type StreamDeliveryStatus =
  | 'queued'
  | 'sending'
  | 'processed'
  | 'needs_review'
  | 'duplicate_ignored'
  | 'failed';

export interface ErpLedgerStreamLine {
  sku: string;
  name: string;
  qty: number;
  unit_price: number;
  cogs_amount: number;
}

export interface ErpLedgerStreamPayload {
  external_ref: string;
  currency: 'IDR';
  subtotal: number;
  tax_ppn: number;
  total: number;
  cogs_total?: number;
  supplier_name?: string;
  movement_type?: string;
  lines: ErpLedgerStreamLine[];
}

export interface ErpLedgerStreamEnvelope {
  event_id: string;
  event_type: ErpLedgerEventType;
  schema_version: '1.0';
  tenant_id: string;
  source_app: 'mini-erp';
  occurred_at: string;
  idempotency_key: string;
  payload: ErpLedgerStreamPayload;
}

export interface ErpStreamOutboxRecord {
  id: string;
  envelope: ErpLedgerStreamEnvelope;
  status: StreamDeliveryStatus;
  attempts: number;
  httpStatus: number | null;
  inboxId: string | null;
  journalEntryId: string | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ErpLedgerStreamPublicConfig {
  enabled: boolean;
  ledgerUrl: string;
  tenantId: string;
  idrMultiplier: number;
  ppnRate: number;
  hasSecret: boolean;
  secretHint: string | null;
}

export interface UpdateErpLedgerStreamConfigPayload {
  enabled?: boolean;
  ledgerUrl?: string;
  tenantId?: string;
  signingSecret?: string;
  idrMultiplier?: number;
  ppnRate?: number;
}

export interface LedgerStreamStateResponse {
  config: ErpLedgerStreamPublicConfig;
  outbox: ErpStreamOutboxRecord[];
}

export function normalizeLedgerBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

export function maskSecretValue(secret: string): string | null {
  const trimmed = secret.trim();
  if (!trimmed) return null;
  if (trimmed.length <= 11) return `${trimmed.slice(0, 3)}...`;
  return `${trimmed.slice(0, 7)}...${trimmed.slice(-4)}`;
}

function utf8Bytes(input: string): Uint8Array {
  const encoded = encodeURIComponent(input);
  const bytes: number[] = [];
  for (let i = 0; i < encoded.length; i += 1) {
    if (encoded[i] === '%') {
      bytes.push(parseInt(encoded.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      bytes.push(encoded.charCodeAt(i));
    }
  }
  return new Uint8Array(bytes);
}

function bufferToHex(buf: ArrayBuffer): string {
  const view = new Uint8Array(buf);
  let hex = '';
  for (let i = 0; i < view.length; i += 1) {
    hex += view[i].toString(16).padStart(2, '0');
  }
  return hex;
}

export function generateBrowserEventId(nowMs = Date.now()): string {
  const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  let time = Math.floor(nowMs);
  let timePart = '';
  for (let i = 0; i < 10; i += 1) {
    timePart = alphabet[time % 32] + timePart;
    time = Math.floor(time / 32);
  }
  const randBytes = new Uint8Array(16);
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(randBytes);
  } else {
    for (let i = 0; i < 16; i += 1) {
      randBytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let randPart = '';
  for (let i = 0; i < 16; i += 1) {
    randPart += alphabet[randBytes[i] % 32];
  }
  return `${timePart}${randPart}`;
}

export async function signBrowserStreamPayload(
  timestamp: string,
  rawBody: string,
  signingSecret: string
): Promise<string> {
  const trimmed = signingSecret.trim();
  if (!trimmed) {
    throw new Error('Ledger stream signing secret is empty');
  }
  const keyBytes = utf8Bytes(trimmed);
  const msgBytes = utf8Bytes(`${timestamp}.${rawBody}`);
  const cryptoKey = await globalThis.crypto.subtle.importKey(
    'raw',
    keyBytes.buffer as ArrayBuffer,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await globalThis.crypto.subtle.sign('HMAC', cryptoKey, msgBytes.buffer as ArrayBuffer);
  return bufferToHex(sig);
}

export function buildBrowserPoReceivedEnvelope(params: {
  tenantId: string;
  poId: string;
  receiptBatchRef: string;
  supplierName: string;
  lines: Array<{ sku: string; name: string; qty: number; unitCost: number }>;
  idrMultiplier?: number;
  ppnRate?: number;
}): ErpLedgerStreamEnvelope {
  const multiplier = Math.max(1, Math.round(params.idrMultiplier ?? 16000));
  const ppnRate = Math.min(1, Math.max(0, params.ppnRate ?? 0.11));

  const streamLines: ErpLedgerStreamLine[] = params.lines.map((line, index) => {
    const qty = Math.max(1, Math.round(line.qty));
    const unitPriceIdr = Math.max(1, Math.round(line.unitCost * multiplier));
    return {
      sku: line.sku.trim() || `SKU-${index + 1}`,
      name: line.name.trim() || line.sku.trim() || `Item ${index + 1}`,
      qty,
      unit_price: unitPriceIdr,
      cogs_amount: qty * unitPriceIdr,
    };
  });

  const subtotal = streamLines.reduce((sum, l) => sum + l.qty * l.unit_price, 0);
  const taxPpn = Math.max(0, Math.round(subtotal * ppnRate));
  const total = subtotal + taxPpn;

  const poClean = params.poId.trim();
  const batchClean = params.receiptBatchRef.trim();

  return {
    event_id: generateBrowserEventId(),
    event_type: 'po.received',
    schema_version: '1.0',
    tenant_id: params.tenantId.trim(),
    source_app: 'mini-erp',
    occurred_at: new Date().toISOString(),
    idempotency_key: `erp:po:${poClean}:rcv:${batchClean}`,
    payload: {
      external_ref: `${poClean.toUpperCase()}-${batchClean}`,
      currency: 'IDR',
      subtotal,
      tax_ppn: taxPpn,
      total,
      supplier_name: params.supplierName.trim(),
      lines: streamLines,
    },
  };
}

export function buildBrowserCogsEnvelope(params: {
  tenantId: string;
  movementId: string;
  movementType: 'issue' | 'adjust';
  sku: string;
  productName: string;
  qty: number;
  unitCost: number;
  idrMultiplier?: number;
}): ErpLedgerStreamEnvelope {
  const absQty = Math.max(1, Math.round(Math.abs(params.qty)));
  const multiplier = Math.max(1, Math.round(params.idrMultiplier ?? 16000));
  const unitPriceIdr = Math.max(1, Math.round(params.unitCost * multiplier));
  const cogsTotal = absQty * unitPriceIdr;
  const movClean = params.movementId.trim();

  return {
    event_id: generateBrowserEventId(),
    event_type: 'inventory.cogs_posted',
    schema_version: '1.0',
    tenant_id: params.tenantId.trim(),
    source_app: 'mini-erp',
    occurred_at: new Date().toISOString(),
    idempotency_key: `erp:movement:${movClean}`,
    payload: {
      external_ref: movClean.toUpperCase(),
      currency: 'IDR',
      subtotal: cogsTotal,
      tax_ppn: 0,
      total: cogsTotal,
      cogs_total: cogsTotal,
      movement_type: params.movementType,
      lines: [
        {
          sku: params.sku.trim() || 'SKU-UNKNOWN',
          name: params.productName.trim() || params.sku.trim() || 'Inventory Item',
          qty: absQty,
          unit_price: unitPriceIdr,
          cogs_amount: cogsTotal,
        },
      ],
    },
  };
}

export const ledgerStreamApi = {
  getState() {
    return apiClient.get<LedgerStreamStateResponse>('/integrations/ledger-stream');
  },
  updateConfig(payload: UpdateErpLedgerStreamConfigPayload) {
    return apiClient.put<LedgerStreamStateResponse>('/integrations/ledger-stream/config', payload);
  },
  pingHealth() {
    return apiClient.post<{ ok: boolean; service: string; message: string }>(
      '/integrations/ledger-stream/ping'
    );
  },
  sendTest(eventType: ErpLedgerEventType) {
    return apiClient.post<{ record: ErpStreamOutboxRecord; outbox: ErpStreamOutboxRecord[] }>(
      '/integrations/ledger-stream/test',
      { eventType }
    );
  },
  retry(id?: string) {
    return apiClient.post<{ outbox: ErpStreamOutboxRecord[] }>(
      '/integrations/ledger-stream/retry',
      id ? { id } : {}
    );
  },
  clearDelivered() {
    return apiClient.delete<{ outbox: ErpStreamOutboxRecord[] }>(
      '/integrations/ledger-stream/delivered'
    );
  },
};
