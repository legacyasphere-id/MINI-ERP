import { createHmac, randomBytes } from 'node:crypto';

export type ErpLedgerEventType = 'po.received' | 'inventory.cogs_posted';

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

export type StreamDeliveryStatus =
  | 'queued'
  | 'sending'
  | 'processed'
  | 'needs_review'
  | 'duplicate_ignored'
  | 'failed';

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

export interface ErpLedgerStreamConfigInput {
  enabled?: boolean;
  ledgerUrl?: string;
  tenantId?: string;
  signingSecret?: string;
  idrMultiplier?: number;
  ppnRate?: number;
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

interface InternalConfig {
  enabled: boolean;
  ledgerUrl: string;
  tenantId: string;
  signingSecret: string;
  idrMultiplier: number;
  ppnRate: number;
}

const MAX_OUTBOX_RECORDS = 50;

function loadEnvDefaults(): InternalConfig {
  const rawMult = Number(process.env.LEDGER_IDR_MULTIPLIER);
  const rawPpn = Number(process.env.LEDGER_PPN_RATE);

  return {
    enabled: process.env.LEDGER_STREAM_ENABLED === 'true',
    ledgerUrl: (process.env.LEDGER_API_URL ?? 'http://127.0.0.1:8000').trim(),
    tenantId: (process.env.LEDGER_TENANT_ID ?? '').trim(),
    signingSecret: (process.env.LEDGER_STREAM_SECRET ?? '').trim(),
    idrMultiplier: Number.isFinite(rawMult) && rawMult > 0 ? Math.round(rawMult) : 16000,
    ppnRate: Number.isFinite(rawPpn) && rawPpn >= 0 && rawPpn <= 1 ? rawPpn : 0.11,
  };
}

export function normalizeLedgerUrl(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

export function maskSigningSecret(secret: string): string | null {
  const trimmed = secret.trim();
  if (!trimmed) return null;
  if (trimmed.length <= 11) return `${trimmed.slice(0, 3)}...`;
  return `${trimmed.slice(0, 7)}...${trimmed.slice(-4)}`;
}

export function generateErpEventId(nowMs = Date.now()): string {
  const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  let time = Math.floor(nowMs);
  let timePart = '';
  for (let i = 0; i < 10; i += 1) {
    timePart = alphabet[time % 32] + timePart;
    time = Math.floor(time / 32);
  }
  const bytes = randomBytes(16);
  let randPart = '';
  for (let i = 0; i < 16; i += 1) {
    randPart += alphabet[bytes[i] % 32];
  }
  return `${timePart}${randPart}`;
}

export function signLedgerStreamPayload(
  timestamp: string,
  rawBody: string,
  signingSecret: string
): string {
  const secret = signingSecret.trim();
  if (!secret) {
    throw new Error('Ledger stream signing secret is empty');
  }
  return createHmac('sha256', secret).update(`${timestamp}.${rawBody}`, 'utf8').digest('hex');
}

export function buildPoReceivedEnvelope(params: {
  tenantId: string;
  poId: string;
  receiptBatchRef: string;
  supplierName: string;
  lines: Array<{ sku: string; name: string; qty: number; unitCost: number }>;
  idrMultiplier?: number;
  ppnRate?: number;
  occurredAt?: string;
  eventId?: string;
}): ErpLedgerStreamEnvelope {
  if (params.lines.length === 0) {
    throw new Error('Cannot build po.received stream envelope with zero received lines');
  }

  const multiplier = Math.max(1, Math.round(params.idrMultiplier ?? 16000));
  const ppnRate = Math.min(1, Math.max(0, params.ppnRate ?? 0.11));

  const streamLines: ErpLedgerStreamLine[] = params.lines.map((line, index) => {
    const qty = Math.max(1, Math.round(line.qty));
    const unitPriceIdr = Math.max(1, Math.round(line.unitCost * multiplier));
    const lineSubtotal = qty * unitPriceIdr;
    return {
      sku: line.sku.trim() || `SKU-${index + 1}`,
      name: line.name.trim() || line.sku.trim() || `Item ${index + 1}`,
      qty,
      unit_price: unitPriceIdr,
      cogs_amount: lineSubtotal,
    };
  });

  const subtotal = streamLines.reduce((sum, l) => sum + l.qty * l.unit_price, 0);
  const taxPpn = Math.max(0, Math.round(subtotal * ppnRate));
  const total = subtotal + taxPpn;

  if (subtotal <= 0 || total <= 0 || subtotal + taxPpn !== total) {
    throw new Error('Deterministic integer IDR balance check failed for po.received');
  }

  const poClean = params.poId.trim();
  const batchClean = params.receiptBatchRef.trim();

  return {
    event_id: params.eventId ?? generateErpEventId(),
    event_type: 'po.received',
    schema_version: '1.0',
    tenant_id: params.tenantId.trim(),
    source_app: 'mini-erp',
    occurred_at: params.occurredAt ?? new Date().toISOString(),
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

export function buildInventoryCogsEnvelope(params: {
  tenantId: string;
  movementId: string;
  movementType: 'issue' | 'adjust';
  sku: string;
  productName: string;
  qty: number;
  unitCost: number;
  idrMultiplier?: number;
  occurredAt?: string;
  eventId?: string;
}): ErpLedgerStreamEnvelope {
  const absQty = Math.max(1, Math.round(Math.abs(params.qty)));
  const multiplier = Math.max(1, Math.round(params.idrMultiplier ?? 16000));
  const unitPriceIdr = Math.max(1, Math.round(params.unitCost * multiplier));
  const cogsTotal = absQty * unitPriceIdr;

  const movClean = params.movementId.trim();

  return {
    event_id: params.eventId ?? generateErpEventId(),
    event_type: 'inventory.cogs_posted',
    schema_version: '1.0',
    tenant_id: params.tenantId.trim(),
    source_app: 'mini-erp',
    occurred_at: params.occurredAt ?? new Date().toISOString(),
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

class LedgerStreamProducerService {
  private config: InternalConfig = loadEnvDefaults();
  private outbox: ErpStreamOutboxRecord[] = [];

  getPublicConfig(): ErpLedgerStreamPublicConfig {
    return {
      enabled: this.config.enabled,
      ledgerUrl: this.config.ledgerUrl,
      tenantId: this.config.tenantId,
      idrMultiplier: this.config.idrMultiplier,
      ppnRate: this.config.ppnRate,
      hasSecret: this.config.signingSecret.length > 0,
      secretHint: maskSigningSecret(this.config.signingSecret),
    };
  }

  getOutbox(): ErpStreamOutboxRecord[] {
    return [...this.outbox];
  }

  updateConfig(patch: ErpLedgerStreamConfigInput): ErpLedgerStreamPublicConfig {
    if (typeof patch.enabled === 'boolean') {
      this.config.enabled = patch.enabled;
    }
    if (typeof patch.ledgerUrl === 'string' && patch.ledgerUrl.trim() !== '') {
      this.config.ledgerUrl = normalizeLedgerUrl(patch.ledgerUrl);
    }
    if (typeof patch.tenantId === 'string') {
      this.config.tenantId = patch.tenantId.trim();
    }
    if (typeof patch.signingSecret === 'string' && patch.signingSecret.trim() !== '') {
      this.config.signingSecret = patch.signingSecret.trim();
    }
    if (typeof patch.idrMultiplier === 'number' && Number.isFinite(patch.idrMultiplier) && patch.idrMultiplier >= 1) {
      this.config.idrMultiplier = Math.round(patch.idrMultiplier);
    }
    if (typeof patch.ppnRate === 'number' && Number.isFinite(patch.ppnRate) && patch.ppnRate >= 0 && patch.ppnRate <= 1) {
      this.config.ppnRate = patch.ppnRate;
    }
    return this.getPublicConfig();
  }

  async pingHealth(): Promise<{ ok: boolean; service: string; message: string }> {
    const baseUrl = normalizeLedgerUrl(this.config.ledgerUrl);
    if (!baseUrl) {
      return { ok: false, service: '', message: 'Ledger Base URL is not configured' };
    }
    try {
      const response = await fetch(`${baseUrl}/api/v1/health`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });
      const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
      if (response.ok && body.status === 'ok') {
        const service = typeof body.service === 'string' ? body.service : 'legacya-ledger';
        return { ok: true, service, message: `Connected to ${service} (${baseUrl})` };
      }
      return {
        ok: false,
        service: '',
        message: `Unexpected health response (HTTP ${response.status})`,
      };
    } catch (err: unknown) {
      return {
        ok: false,
        service: '',
        message: err instanceof Error ? err.message : 'Unable to reach Legacya Ledger',
      };
    }
  }

  private async transmit(envelope: ErpLedgerStreamEnvelope): Promise<{
    status: StreamDeliveryStatus;
    httpStatus: number | null;
    inboxId: string | null;
    journalEntryId: string | null;
    errorMessage: string | null;
  }> {
    const baseUrl = normalizeLedgerUrl(this.config.ledgerUrl);
    if (!baseUrl) {
      return {
        status: 'failed',
        httpStatus: null,
        inboxId: null,
        journalEntryId: null,
        errorMessage: 'Ledger Base URL is empty',
      };
    }
    if (!this.config.signingSecret) {
      return {
        status: 'queued',
        httpStatus: null,
        inboxId: null,
        journalEntryId: null,
        errorMessage: 'HMAC signing secret not configured; event held in outbox',
      };
    }
    if (!envelope.tenant_id || envelope.tenant_id === 'unconfigured-tenant') {
      return {
        status: 'queued',
        httpStatus: null,
        inboxId: null,
        journalEntryId: null,
        errorMessage: 'Workspace Tenant ID not configured; event held in outbox',
      };
    }

    try {
      const rawBody = JSON.stringify(envelope);
      const timestamp = String(Math.floor(Date.now() / 1000));
      const signature = signLedgerStreamPayload(timestamp, rawBody, this.config.signingSecret);

      const response = await fetch(`${baseUrl}/api/v1/streams/events`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'X-Legacya-Source': 'mini-erp',
          'X-Legacya-Timestamp': timestamp,
          'X-Legacya-Signature': signature,
        },
        body: rawBody,
      });

      const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
      const rawStatus = typeof body.status === 'string' ? body.status : '';
      const inboxId = typeof body.inbox_id === 'string' ? body.inbox_id : null;
      const journalEntryId = typeof body.journal_entry_id === 'string' ? body.journal_entry_id : null;

      if (response.ok) {
        const status: StreamDeliveryStatus =
          rawStatus === 'duplicate_ignored'
            ? 'duplicate_ignored'
            : rawStatus === 'needs_review'
              ? 'needs_review'
              : 'processed';
        return { status, httpStatus: response.status, inboxId, journalEntryId, errorMessage: null };
      }

      const errorMessage =
        typeof body.message === 'string' && body.message.trim() !== ''
          ? body.message
          : `Ledger rejected event (HTTP ${response.status})`;
      return { status: 'failed', httpStatus: response.status, inboxId, journalEntryId, errorMessage };
    } catch (err: unknown) {
      return {
        status: 'failed',
        httpStatus: null,
        inboxId: null,
        journalEntryId: null,
        errorMessage: err instanceof Error ? err.message : 'Network error reaching Legacya Ledger',
      };
    }
  }

  async enqueueAndDispatch(envelope: ErpLedgerStreamEnvelope): Promise<ErpStreamOutboxRecord> {
    const nowIso = new Date().toISOString();
    const record: ErpStreamOutboxRecord = {
      id: envelope.event_id,
      envelope,
      status: 'queued',
      attempts: 0,
      httpStatus: null,
      inboxId: null,
      journalEntryId: null,
      errorMessage: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    this.outbox = [record, ...this.outbox].slice(0, MAX_OUTBOX_RECORDS);

    if (!this.config.enabled) {
      record.errorMessage = 'Stream producer disabled; event saved in local outbox';
      return { ...record };
    }

    record.status = 'sending';
    record.attempts += 1;
    const result = await this.transmit(envelope);
    record.status = result.status;
    record.httpStatus = result.httpStatus;
    record.inboxId = result.inboxId;
    record.journalEntryId = result.journalEntryId;
    record.errorMessage = result.errorMessage;
    record.updatedAt = new Date().toISOString();

    return { ...record };
  }

  async emitPoReceived(params: {
    poId: string;
    receiptBatchRef: string;
    supplierName: string;
    lines: Array<{ sku: string; name: string; qty: number; unitCost: number }>;
  }): Promise<ErpStreamOutboxRecord | null> {
    if (params.lines.length === 0) return null;
    if (!this.config.enabled && !this.config.tenantId) return null;

    const envelope = buildPoReceivedEnvelope({
      tenantId: this.config.tenantId || 'unconfigured-tenant',
      poId: params.poId,
      receiptBatchRef: params.receiptBatchRef,
      supplierName: params.supplierName,
      lines: params.lines,
      idrMultiplier: this.config.idrMultiplier,
      ppnRate: this.config.ppnRate,
    });
    return this.enqueueAndDispatch(envelope);
  }

  async emitInventoryCogsPosted(params: {
    movementId: string;
    movementType: 'issue' | 'adjust';
    sku: string;
    productName: string;
    qty: number;
    unitCost: number;
  }): Promise<ErpStreamOutboxRecord | null> {
    if (!this.config.enabled && !this.config.tenantId) return null;

    const envelope = buildInventoryCogsEnvelope({
      tenantId: this.config.tenantId || 'unconfigured-tenant',
      movementId: params.movementId,
      movementType: params.movementType,
      sku: params.sku,
      productName: params.productName,
      qty: params.qty,
      unitCost: params.unitCost,
      idrMultiplier: this.config.idrMultiplier,
    });
    return this.enqueueAndDispatch(envelope);
  }

  async sendTestEvent(kind: ErpLedgerEventType): Promise<ErpStreamOutboxRecord> {
    const suffix = Date.now().toString().slice(-6);
    if (kind === 'po.received') {
      const envelope = buildPoReceivedEnvelope({
        tenantId: this.config.tenantId || 'unconfigured-tenant',
        poId: `po-test-${suffix}`,
        receiptBatchRef: '01',
        supplierName: 'TechVault Distributors',
        idrMultiplier: this.config.idrMultiplier,
        ppnRate: this.config.ppnRate,
        lines: [{ sku: 'ELEC-SSD-001', name: '2TB NVMe SSD', qty: 2, unitCost: 145 }],
      });
      return this.enqueueAndDispatch(envelope);
    }

    const envelope = buildInventoryCogsEnvelope({
      tenantId: this.config.tenantId || 'unconfigured-tenant',
      movementId: `mov-test-${suffix}`,
      movementType: 'issue',
      sku: 'PRPH-KBD-001',
      productName: 'Mechanical Keyboard TKL',
      qty: 2,
      unitCost: 80,
      idrMultiplier: this.config.idrMultiplier,
    });
    return this.enqueueAndDispatch(envelope);
  }

  async retryRecord(id: string): Promise<ErpStreamOutboxRecord | null> {
    const target = this.outbox.find((r) => r.id === id);
    if (!target) return null;

    if (target.envelope.tenant_id === 'unconfigured-tenant' && this.config.tenantId) {
      target.envelope = {
        ...target.envelope,
        tenant_id: this.config.tenantId,
      };
    }

    target.status = 'sending';
    target.attempts += 1;
    const result = await this.transmit(target.envelope);
    target.status = result.status;
    target.httpStatus = result.httpStatus;
    target.inboxId = result.inboxId;
    target.journalEntryId = result.journalEntryId;
    target.errorMessage = result.errorMessage;
    target.updatedAt = new Date().toISOString();

    return { ...target };
  }

  async retryAllPending(): Promise<ErpStreamOutboxRecord[]> {
    const pending = this.outbox.filter((r) => r.status === 'queued' || r.status === 'failed');
    const updated: ErpStreamOutboxRecord[] = [];
    for (const item of pending) {
      const res = await this.retryRecord(item.id);
      if (res) updated.push(res);
    }
    return updated;
  }

  clearDelivered(): void {
    this.outbox = this.outbox.filter((r) => r.status === 'queued' || r.status === 'failed');
  }

  resetForTests(): void {
    this.config = loadEnvDefaults();
    this.outbox = [];
  }
}

export const ledgerStreamService = new LedgerStreamProducerService();
