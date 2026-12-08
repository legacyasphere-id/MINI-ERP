import { AxiosError, AxiosHeaders, type AxiosAdapter, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios';
import type { MovementType, StockStatus } from '@/types/inventory.types';
import type { User, UserRole } from '@/types/user.types';
import type { ApiProduct, ProductsResponse } from './products.service';
import type { ApiMovement, MovementsResponse } from './movements.service';
import type { ApiPurchaseOrder, OrdersResponse } from './orders.service';
import type { ApiSupplier } from './suppliers.service';
import type { DashboardStats } from './dashboard.service';
import type { AnalyticsStats } from './analytics.service';
import type { AppSettings } from './settings.service';
import {
  buildBrowserCogsEnvelope,
  buildBrowserPoReceivedEnvelope,
  maskSecretValue,
  normalizeLedgerBaseUrl,
  signBrowserStreamPayload,
  type ErpLedgerEventType,
  type ErpLedgerStreamEnvelope,
  type ErpLedgerStreamPublicConfig,
  type ErpStreamOutboxRecord,
  type StreamDeliveryStatus,
} from './ledgerStream.service';

export const DEMO_TOKEN = 'demo-offline-seed-token';
export const DEMO_ADMIN_EMAIL = 'admin@inventoryos.com';
export const DEMO_ADMIN_PASSWORD = 'password123';

const DEMO_MODE_KEY = 'inventoryos_demo_mode';
const DEMO_STATE_KEY = 'inventoryos_demo_state_v1';
const DEMO_LEDGER_SECRET_KEY = 'inventoryos_demo_ledger_secret_v1';

type DemoListener = () => void;
const listeners = new Set<DemoListener>();

function emitChange(): void {
  for (const fn of listeners) {
    fn();
  }
}

export function subscribeDemoMode(listener: DemoListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function isEnvDemoMode(): boolean {
  const meta = import.meta as unknown as { env?: Record<string, unknown> };
  const raw = meta.env?.VITE_DEMO_MODE;
  return raw === 'true' || raw === true;
}

function getStorage(kind: 'sessionStorage' | 'localStorage'): Storage | null {
  try {
    const target = (globalThis as Record<string, unknown>)[kind];
    return target ? (target as Storage) : null;
  } catch {
    return null;
  }
}

export function isDemoModeActive(): boolean {
  if (isEnvDemoMode()) return true;
  const session = getStorage('sessionStorage');
  if (session?.getItem(DEMO_MODE_KEY) === 'true') return true;
  const local = getStorage('localStorage');
  if (local?.getItem('token') === DEMO_TOKEN) return true;
  return false;
}

export function enableDemoMode(): void {
  const session = getStorage('sessionStorage');
  session?.setItem(DEMO_MODE_KEY, 'true');
  ensureState();
  emitChange();
}

export function disableDemoMode(): void {
  const session = getStorage('sessionStorage');
  session?.removeItem(DEMO_MODE_KEY);
  const local = getStorage('localStorage');
  if (local?.getItem('token') === DEMO_TOKEN) {
    local.removeItem('token');
  }
  emitChange();
}

export function isDemoCredentials(email: string, password: string): boolean {
  return email.trim().toLowerCase() === DEMO_ADMIN_EMAIL && password === DEMO_ADMIN_PASSWORD;
}

export function shouldRedirectOn401(requestUrl?: string, currentPathname?: string): boolean {
  const pathname = currentPathname ?? '';
  if (pathname === '/login' || pathname.endsWith('/login')) {
    return false;
  }
  const cleanUrl = (requestUrl ?? '').split('?')[0].replace(/\/+$/, '');
  if (cleanUrl.endsWith('/auth/login')) {
    return false;
  }
  return true;
}

export function classifyLoginError(
  err: unknown
): 'invalid_credentials' | 'service_unavailable' | 'other' {
  if (!err || typeof err !== 'object') return 'service_unavailable';

  const maybeAxios = err as {
    code?: string;
    response?: { status?: number; data?: { code?: string; error?: string } };
  };

  const status = maybeAxios.response?.status;
  const bodyCode = maybeAxios.response?.data?.code;

  if (status === 401) {
    return 'invalid_credentials';
  }
  if (bodyCode === 'DB_UNAVAILABLE') {
    return 'service_unavailable';
  }
  if (typeof status === 'number' && status >= 500) {
    return 'service_unavailable';
  }
  if (status === undefined) {
    return 'service_unavailable';
  }
  return 'other';
}

// ---------------------------------------------------------------------------
// Seed State Types & Initial Data (mirrors prisma/seed.ts + seed-movements.sql)
// ---------------------------------------------------------------------------

interface DemoProductRecord {
  id: string;
  sku: string;
  name: string;
  categoryId: string;
  categoryName: string;
  locationZone: string;
  locationRack: string;
  locationBin: string;
  currentQty: number;
  minQty: number;
  maxQty: number;
  unit: string;
  costPrice: number;
  updatedAt: string;
}

interface DemoPOLineRecord {
  id: string;
  sku: string;
  productId: string | null;
  orderedQty: number;
  receivedQty: number;
  unitCost: number;
}

interface DemoPORecord {
  id: string;
  supplierName: string;
  status: 'draft' | 'confirmed' | 'partial' | 'received';
  expectedDelivery: string;
  createdAt: string;
  updatedAt: string;
  note: string | null;
  lines: DemoPOLineRecord[];
}

interface DemoSupplierRecord {
  id: string;
  name: string;
  leadTimeDays: number;
  reliabilityScore: number;
}

interface DemoUserRecord extends User {
  password: string;
}

interface DemoMovementRecord {
  id: string;
  type: MovementType;
  productId: string;
  qty: number;
  fromLocation: string | null;
  toLocation: string | null;
  operatorId: string | null;
  referenceId: string;
  note: string | null;
  timestamp: string;
}

interface DemoLedgerConfig {
  enabled: boolean;
  ledgerUrl: string;
  tenantId: string;
  idrMultiplier: number;
  ppnRate: number;
}

interface DemoState {
  products: DemoProductRecord[];
  orders: DemoPORecord[];
  suppliers: DemoSupplierRecord[];
  movements: DemoMovementRecord[];
  users: DemoUserRecord[];
  settings: AppSettings;
  ledgerConfig: DemoLedgerConfig;
  ledgerOutbox: ErpStreamOutboxRecord[];
  currentUserId: string;
  seq: number;
}

const CATEGORY_IDS: Record<string, string> = {
  Storage: 'cat-storage',
  Electronics: 'cat-electronics',
  Peripherals: 'cat-peripherals',
  Cables: 'cat-cables',
  Office: 'cat-office',
};

const SEED_STOCK_ITEMS = [
  { id: 'itm-001', sku: 'ELEC-SSD-001',  name: '2TB NVMe SSD',                  category: 'Storage',     zone: 'A', rack: '01', bin: 'B3', currentQty: 4,   minQty: 10,  maxQty: 100, unit: 'pcs',  costPrice: 150.00 },
  { id: 'itm-002', sku: 'ELEC-RAM-001',  name: 'DDR5 32GB Module',               category: 'Electronics', zone: 'A', rack: '02', bin: 'A1', currentQty: 6,   minQty: 15,  maxQty: 120, unit: 'pcs',  costPrice: 120.00 },
  { id: 'itm-003', sku: 'PRPH-KBD-001',  name: 'Mechanical Keyboard TKL',        category: 'Peripherals', zone: 'B', rack: '01', bin: 'C2', currentQty: 18,  minQty: 20,  maxQty: 80,  unit: 'pcs',  costPrice:  80.00 },
  { id: 'itm-004', sku: 'PRPH-MOU-001',  name: 'Wireless Ergonomic Mouse',       category: 'Peripherals', zone: 'B', rack: '01', bin: 'C4', currentQty: 22,  minQty: 20,  maxQty: 100, unit: 'pcs',  costPrice:  60.00 },
  { id: 'itm-005', sku: 'CABL-USB-001',  name: 'USB-C Cable 2m',                 category: 'Cables',      zone: 'B', rack: '03', bin: 'A2', currentQty: 210, minQty: 50,  maxQty: 200, unit: 'pcs',  costPrice:   8.00 },
  { id: 'itm-006', sku: 'ELEC-MON-001',  name: '27" 4K IPS Monitor',             category: 'Electronics', zone: 'A', rack: '04', bin: 'A1', currentQty: 11,  minQty: 5,   maxQty: 40,  unit: 'pcs',  costPrice: 320.00 },
  { id: 'itm-007', sku: 'STRG-HDD-001',  name: '8TB HDD Enterprise',             category: 'Storage',     zone: 'A', rack: '01', bin: 'C1', currentQty: 19,  minQty: 8,   maxQty: 60,  unit: 'pcs',  costPrice:  95.00 },
  { id: 'itm-008', sku: 'CABL-ETH-001',  name: 'Cat6A Ethernet 5m',              category: 'Cables',      zone: 'B', rack: '03', bin: 'B1', currentQty: 87,  minQty: 30,  maxQty: 150, unit: 'pcs',  costPrice:  12.00 },
  { id: 'itm-009', sku: 'PRPH-CAM-001',  name: 'Webcam 4K 60fps',                category: 'Peripherals', zone: 'B', rack: '02', bin: 'A3', currentQty: 9,   minQty: 10,  maxQty: 50,  unit: 'pcs',  costPrice: 110.00 },
  { id: 'itm-010', sku: 'OFFC-PPR-001',  name: 'A4 Copy Paper 80gsm (Ream)',     category: 'Office',      zone: 'C', rack: '01', bin: 'A1', currentQty: 340, minQty: 100, maxQty: 500, unit: 'ream', costPrice:   8.00 },
  { id: 'itm-011', sku: 'ELEC-UPS-001',  name: 'UPS 1500VA Tower',               category: 'Electronics', zone: 'A', rack: '05', bin: 'B2', currentQty: 3,   minQty: 4,   maxQty: 20,  unit: 'pcs',  costPrice: 210.00 },
  { id: 'itm-012', sku: 'CABL-HDMI-001', name: 'HDMI 2.1 Cable 3m',              category: 'Cables',      zone: 'B', rack: '03', bin: 'C3', currentQty: 55,  minQty: 20,  maxQty: 100, unit: 'pcs',  costPrice:  15.00 },
  { id: 'itm-013', sku: 'PRPH-SPK-001',  name: 'USB Desk Speaker Pair',          category: 'Peripherals', zone: 'B', rack: '02', bin: 'C1', currentQty: 28,  minQty: 10,  maxQty: 60,  unit: 'pcs',  costPrice:  55.00 },
  { id: 'itm-014', sku: 'STRG-SSD-001',  name: 'SATA SSD 1TB',                   category: 'Storage',     zone: 'A', rack: '03', bin: 'A4', currentQty: 32,  minQty: 15,  maxQty: 80,  unit: 'pcs',  costPrice:  75.00 },
  { id: 'itm-015', sku: 'OFFC-INK-001',  name: 'Printer Ink Cartridge Set',      category: 'Office',      zone: 'C', rack: '02', bin: 'B2', currentQty: 12,  minQty: 15,  maxQty: 60,  unit: 'set',  costPrice:  35.00 },
  { id: 'itm-016', sku: 'ELEC-RPI-001',  name: 'Raspberry Pi 5 4GB',             category: 'Electronics', zone: 'A', rack: '02', bin: 'C3', currentQty: 45,  minQty: 10,  maxQty: 100, unit: 'pcs',  costPrice:  80.00 },
  { id: 'itm-017', sku: 'PRPH-HUB-001',  name: 'USB-C 10-Port Hub',              category: 'Peripherals', zone: 'B', rack: '04', bin: 'A1', currentQty: 34,  minQty: 10,  maxQty: 80,  unit: 'pcs',  costPrice:  45.00 },
  { id: 'itm-018', sku: 'CABL-PWR-001',  name: 'IEC C13 Power Cable 3m',         category: 'Cables',      zone: 'B', rack: '03', bin: 'D1', currentQty: 120, minQty: 40,  maxQty: 200, unit: 'pcs',  costPrice:  10.00 },
  { id: 'itm-019', sku: 'OFFC-DSK-001',  name: 'Standing Desk Converter',        category: 'Office',      zone: 'C', rack: '03', bin: 'A1', currentQty: 7,   minQty: 3,   maxQty: 20,  unit: 'pcs',  costPrice: 185.00 },
  { id: 'itm-020', sku: 'ELEC-SWT-001',  name: '24-Port Managed Network Switch', category: 'Electronics', zone: 'A', rack: '06', bin: 'A1', currentQty: 8,   minQty: 2,   maxQty: 15,  unit: 'pcs',  costPrice: 380.00 },
] as const;

function hoursAgoIso(hours: number): string {
  return new Date(Date.now() - hours * 3600_000).toISOString();
}

function buildInitialState(): DemoState {
  const nowIso = new Date().toISOString();
  const adminId = 'usr-admin-001';

  const products: DemoProductRecord[] = SEED_STOCK_ITEMS.map((item) => ({
    id: item.id,
    sku: item.sku,
    name: item.name,
    categoryId: CATEGORY_IDS[item.category],
    categoryName: item.category,
    locationZone: item.zone,
    locationRack: item.rack,
    locationBin: item.bin,
    currentQty: item.currentQty,
    minQty: item.minQty,
    maxQty: item.maxQty,
    unit: item.unit,
    costPrice: item.costPrice,
    updatedAt: hoursAgoIso(6),
  }));

  const skuToId = Object.fromEntries(products.map((p) => [p.sku, p.id]));

  const rawPOs: Array<{
    id: string;
    supplierName: string;
    status: DemoPORecord['status'];
    expectedDelivery: string;
    createdAt: string;
    lines: Array<{ id: string; sku: string; orderedQty: number; receivedQty: number; unitCost: number }>;
  }> = [
    {
      id: 'po-seed-001', supplierName: 'TechVault Distributors', status: 'confirmed',
      expectedDelivery: '2026-05-29T12:00:00Z', createdAt: '2026-05-22T10:00:00Z',
      lines: [
        { id: 'pol-001-1', sku: 'ELEC-SSD-001', orderedQty: 50, receivedQty: 0, unitCost: 145.00 },
        { id: 'pol-001-2', sku: 'ELEC-RAM-001', orderedQty: 30, receivedQty: 0, unitCost: 118.00 },
      ],
    },
    {
      id: 'po-seed-002', supplierName: 'Peripheral Plus', status: 'confirmed',
      expectedDelivery: '2026-06-02T12:00:00Z', createdAt: '2026-05-23T09:30:00Z',
      lines: [
        { id: 'pol-002-1', sku: 'PRPH-KBD-001', orderedQty: 40, receivedQty: 0, unitCost: 76.00 },
        { id: 'pol-002-2', sku: 'PRPH-HUB-001', orderedQty: 20, receivedQty: 0, unitCost: 42.00 },
        { id: 'pol-002-3', sku: 'PRPH-CAM-001', orderedQty: 15, receivedQty: 0, unitCost: 105.00 },
      ],
    },
    {
      id: 'po-seed-003', supplierName: 'CableKing Supply', status: 'confirmed',
      expectedDelivery: '2026-05-28T12:00:00Z', createdAt: '2026-05-21T14:00:00Z',
      lines: [
        { id: 'pol-003-1', sku: 'CABL-ETH-001', orderedQty: 80, receivedQty: 0, unitCost: 11.50 },
        { id: 'pol-003-2', sku: 'CABL-HDMI-001', orderedQty: 50, receivedQty: 0, unitCost: 13.50 },
      ],
    },
    {
      id: 'po-seed-004', supplierName: 'TechVault Distributors', status: 'partial',
      expectedDelivery: '2026-05-26T12:00:00Z', createdAt: '2026-05-17T08:00:00Z',
      lines: [
        { id: 'pol-004-1', sku: 'ELEC-MON-001', orderedQty: 20, receivedQty: 12, unitCost: 310.00 },
        { id: 'pol-004-2', sku: 'ELEC-UPS-001', orderedQty: 10, receivedQty: 10, unitCost: 200.00 },
      ],
    },
    {
      id: 'po-seed-005', supplierName: 'CableKing Supply', status: 'partial',
      expectedDelivery: '2026-05-25T10:00:00Z', createdAt: '2026-05-19T11:00:00Z',
      lines: [
        { id: 'pol-005-1', sku: 'CABL-USB-001', orderedQty: 100, receivedQty: 95, unitCost: 7.50 },
        { id: 'pol-005-2', sku: 'CABL-PWR-001', orderedQty: 60, receivedQty: 60, unitCost: 9.50 },
      ],
    },
    {
      id: 'po-seed-006', supplierName: 'Office Direct', status: 'received',
      expectedDelivery: '2026-05-10T12:00:00Z', createdAt: '2026-05-05T13:00:00Z',
      lines: [
        { id: 'pol-006-1', sku: 'OFFC-PPR-001', orderedQty: 200, receivedQty: 200, unitCost: 7.80 },
        { id: 'pol-006-2', sku: 'OFFC-INK-001', orderedQty: 30, receivedQty: 30, unitCost: 33.00 },
      ],
    },
    {
      id: 'po-seed-007', supplierName: 'Peripheral Plus', status: 'received',
      expectedDelivery: '2026-05-08T10:00:00Z', createdAt: '2026-05-01T09:00:00Z',
      lines: [
        { id: 'pol-007-1', sku: 'PRPH-MOU-001', orderedQty: 25, receivedQty: 25, unitCost: 57.00 },
        { id: 'pol-007-2', sku: 'PRPH-SPK-001', orderedQty: 15, receivedQty: 15, unitCost: 52.00 },
      ],
    },
    {
      id: 'po-seed-008', supplierName: 'NetCore Solutions', status: 'received',
      expectedDelivery: '2026-04-28T12:00:00Z', createdAt: '2026-04-20T11:00:00Z',
      lines: [
        { id: 'pol-008-1', sku: 'ELEC-SWT-001', orderedQty: 5, receivedQty: 5, unitCost: 365.00 },
        { id: 'pol-008-2', sku: 'ELEC-RPI-001', orderedQty: 20, receivedQty: 20, unitCost: 77.00 },
      ],
    },
    {
      id: 'po-seed-009', supplierName: 'TechVault Distributors', status: 'draft',
      expectedDelivery: '2026-06-10T12:00:00Z', createdAt: '2026-05-25T16:00:00Z',
      lines: [
        { id: 'pol-009-1', sku: 'STRG-SSD-001', orderedQty: 40, receivedQty: 0, unitCost: 72.00 },
        { id: 'pol-009-2', sku: 'STRG-HDD-001', orderedQty: 20, receivedQty: 0, unitCost: 90.00 },
      ],
    },
    {
      id: 'po-seed-010', supplierName: 'Office Direct', status: 'draft',
      expectedDelivery: '2026-06-15T12:00:00Z', createdAt: '2026-05-25T14:00:00Z',
      lines: [
        { id: 'pol-010-1', sku: 'OFFC-DSK-001', orderedQty: 10, receivedQty: 0, unitCost: 178.00 },
        { id: 'pol-010-2', sku: 'OFFC-PPR-001', orderedQty: 150, receivedQty: 0, unitCost: 7.80 },
      ],
    },
  ];

  const orders: DemoPORecord[] = rawPOs.map((po) => ({
    id: po.id,
    supplierName: po.supplierName,
    status: po.status,
    expectedDelivery: new Date(po.expectedDelivery).toISOString(),
    createdAt: new Date(po.createdAt).toISOString(),
    updatedAt: new Date(po.expectedDelivery).toISOString(),
    note: null,
    lines: po.lines.map((line) => ({
      id: line.id,
      sku: line.sku,
      productId: skuToId[line.sku] ?? null,
      orderedQty: line.orderedQty,
      receivedQty: line.receivedQty,
      unitCost: line.unitCost,
    })),
  }));

  const suppliers: DemoSupplierRecord[] = [
    { id: 'sup-001', name: 'TechVault Distributors', leadTimeDays: 5,  reliabilityScore: 94 },
    { id: 'sup-002', name: 'Peripheral Plus',        leadTimeDays: 8,  reliabilityScore: 87 },
    { id: 'sup-003', name: 'CableKing Supply',       leadTimeDays: 4,  reliabilityScore: 91 },
    { id: 'sup-004', name: 'Office Direct',          leadTimeDays: 3,  reliabilityScore: 96 },
    { id: 'sup-005', name: 'NetCore Solutions',      leadTimeDays: 12, reliabilityScore: 78 },
  ];

  const movements: DemoMovementRecord[] = [
    { id: 'mov-020', type: 'receive', productId: 'itm-016', qty: 40, fromLocation: null,      toLocation: 'A-02-C3', operatorId: adminId, referenceId: 'PO-REF-015', note: 'RPi restock - big batch',   timestamp: hoursAgoIso(12) },
    { id: 'mov-019', type: 'receive', productId: 'itm-011', qty: 10, fromLocation: null,      toLocation: 'A-05-B2', operatorId: adminId, referenceId: 'PO-REF-014', note: null,                        timestamp: hoursAgoIso(24) },
    { id: 'mov-018', type: 'issue',   productId: 'itm-003', qty: 12, fromLocation: 'B-01-C2', toLocation: null,      operatorId: adminId, referenceId: '',           note: 'Shipped to client',         timestamp: hoursAgoIso(24 * 2) },
    { id: 'mov-017', type: 'receive', productId: 'itm-006', qty: 6,  fromLocation: null,      toLocation: 'A-04-A1', operatorId: adminId, referenceId: 'PO-REF-013', note: null,                        timestamp: hoursAgoIso(24 * 3) },
    { id: 'mov-016', type: 'receive', productId: 'itm-003', qty: 30, fromLocation: null,      toLocation: 'B-01-C2', operatorId: adminId, referenceId: 'PO-REF-012', note: null,                        timestamp: hoursAgoIso(24 * 4) },
    { id: 'mov-015', type: 'receive', productId: 'itm-002', qty: 25, fromLocation: null,      toLocation: 'A-02-A1', operatorId: adminId, referenceId: 'PO-REF-011', note: 'RAM - urgent reorder',      timestamp: hoursAgoIso(24 * 6) },
    { id: 'mov-014', type: 'issue',   productId: 'itm-016', qty: 5,  fromLocation: 'A-02-C3', toLocation: null,      operatorId: adminId, referenceId: '',           note: 'Dev lab allocation',        timestamp: hoursAgoIso(24 * 8) },
    { id: 'mov-013', type: 'receive', productId: 'itm-020', qty: 5,  fromLocation: null,      toLocation: 'A-06-A1', operatorId: adminId, referenceId: 'PO-REF-010', note: null,                        timestamp: hoursAgoIso(24 * 8 + 2) },
    { id: 'mov-012', type: 'receive', productId: 'itm-001', qty: 20, fromLocation: null,      toLocation: 'A-01-B3', operatorId: adminId, referenceId: 'PO-REF-009', note: 'SSD bulk order',            timestamp: hoursAgoIso(24 * 10) },
    { id: 'mov-011', type: 'receive', productId: 'itm-019', qty: 5,  fromLocation: null,      toLocation: 'C-03-A1', operatorId: adminId, referenceId: 'PO-REF-008', note: null,                        timestamp: hoursAgoIso(24 * 12) },
    { id: 'mov-010', type: 'issue',   productId: 'itm-010', qty: 40, fromLocation: 'C-01-A1', toLocation: null,      operatorId: adminId, referenceId: '',           note: 'Monthly paper supply',      timestamp: hoursAgoIso(24 * 14) },
    { id: 'mov-009', type: 'receive', productId: 'itm-006', qty: 4,  fromLocation: null,      toLocation: 'A-04-A1', operatorId: adminId, referenceId: 'PO-REF-007', note: 'Monitor restock',           timestamp: hoursAgoIso(24 * 15) },
    { id: 'mov-008', type: 'receive', productId: 'itm-011', qty: 8,  fromLocation: null,      toLocation: 'A-05-B2', operatorId: adminId, referenceId: 'PO-REF-006', note: null,                        timestamp: hoursAgoIso(24 * 17) },
    { id: 'mov-007', type: 'issue',   productId: 'itm-012', qty: 8,  fromLocation: 'B-03-C3', toLocation: null,      operatorId: adminId, referenceId: '',           note: null,                        timestamp: hoursAgoIso(24 * 18) },
    { id: 'mov-006', type: 'receive', productId: 'itm-002', qty: 15, fromLocation: null,      toLocation: 'A-02-A1', operatorId: adminId, referenceId: 'PO-REF-005', note: 'RAM batch Q2',              timestamp: hoursAgoIso(24 * 19) },
    { id: 'mov-005', type: 'receive', productId: 'itm-020', qty: 3,  fromLocation: null,      toLocation: 'A-06-A1', operatorId: adminId, referenceId: 'PO-REF-004', note: null,                        timestamp: hoursAgoIso(24 * 21) },
    { id: 'mov-004', type: 'issue',   productId: 'itm-005', qty: 15, fromLocation: 'B-03-A2', toLocation: null,      operatorId: adminId, referenceId: '',           note: 'Dispatched to floor',       timestamp: hoursAgoIso(24 * 23) },
    { id: 'mov-003', type: 'receive', productId: 'itm-016', qty: 20, fromLocation: null,      toLocation: 'A-02-C3', operatorId: adminId, referenceId: 'PO-REF-003', note: null,                        timestamp: hoursAgoIso(24 * 24) },
    { id: 'mov-002', type: 'receive', productId: 'itm-001', qty: 10, fromLocation: null,      toLocation: 'A-01-B3', operatorId: adminId, referenceId: 'PO-REF-002', note: null,                        timestamp: hoursAgoIso(24 * 26) },
    { id: 'mov-001', type: 'receive', productId: 'itm-006', qty: 5,  fromLocation: null,      toLocation: 'A-04-A1', operatorId: adminId, referenceId: 'PO-REF-001', note: 'Initial stock receipt',     timestamp: hoursAgoIso(24 * 28) },
  ];

  const users: DemoUserRecord[] = [
    {
      id: adminId,
      email: DEMO_ADMIN_EMAIL,
      name: 'Admin User',
      role: 'ADMIN',
      password: DEMO_ADMIN_PASSWORD,
      createdAt: hoursAgoIso(24 * 60),
      updatedAt: nowIso,
    },
  ];

  const settings: AppSettings = {
    warehouseName: 'Main Distribution Centre',
    warehouseCode: 'WH-MAIN-001',
    timezone: 'UTC',
    currency: 'USD',
    lowStockPct: 30,
    overstockPct: 110,
    movementLogLimit: 20,
  };

  const meta = import.meta as unknown as { env?: Record<string, unknown> };
  const defaultLedgerUrl =
    typeof meta.env?.VITE_LEDGER_API_URL === 'string' && meta.env.VITE_LEDGER_API_URL.trim()
      ? meta.env.VITE_LEDGER_API_URL.trim()
      : 'http://127.0.0.1:8000';
  const defaultTenantId =
    typeof meta.env?.VITE_LEDGER_TENANT_ID === 'string'
      ? meta.env.VITE_LEDGER_TENANT_ID.trim()
      : '';

  return {
    products,
    orders,
    suppliers,
    movements,
    users,
    settings,
    ledgerConfig: {
      enabled: false,
      ledgerUrl: defaultLedgerUrl,
      tenantId: defaultTenantId,
      idrMultiplier: 16000,
      ppnRate: 0.11,
    },
    ledgerOutbox: [],
    currentUserId: adminId,
    seq: 100,
  };
}

let memoryFallbackState: DemoState | null = null;

function ensureState(): DemoState {
  const session = getStorage('sessionStorage');
  if (session) {
    const raw = session.getItem(DEMO_STATE_KEY);
    if (raw) {
      try {
        return JSON.parse(raw) as DemoState;
      } catch {
        // Fall through and re-seed on corrupted JSON
      }
    }
    const fresh = buildInitialState();
    session.setItem(DEMO_STATE_KEY, JSON.stringify(fresh));
    return fresh;
  }

  if (!memoryFallbackState) {
    memoryFallbackState = buildInitialState();
  }
  return memoryFallbackState;
}

function saveState(state: DemoState): void {
  const session = getStorage('sessionStorage');
  if (session) {
    session.setItem(DEMO_STATE_KEY, JSON.stringify(state));
  } else {
    memoryFallbackState = state;
  }
}

export function resetDemoState(): void {
  memoryFallbackState = null;
  const session = getStorage('sessionStorage');
  session?.removeItem(DEMO_STATE_KEY);
  session?.removeItem(DEMO_LEDGER_SECRET_KEY);
}

function ensureLedgerDefaults(state: DemoState): void {
  if (!state.ledgerConfig) {
    state.ledgerConfig = {
      enabled: false,
      ledgerUrl: 'http://127.0.0.1:8000',
      tenantId: '',
      idrMultiplier: 16000,
      ppnRate: 0.11,
    };
  }
  if (!Array.isArray(state.ledgerOutbox)) {
    state.ledgerOutbox = [];
  }
}

function getDemoSigningSecret(): string {
  return getStorage('sessionStorage')?.getItem(DEMO_LEDGER_SECRET_KEY) ?? '';
}

function setDemoSigningSecret(secret: string): void {
  const session = getStorage('sessionStorage');
  if (!session) return;
  if (secret.trim()) {
    session.setItem(DEMO_LEDGER_SECRET_KEY, secret.trim());
  } else {
    session.removeItem(DEMO_LEDGER_SECRET_KEY);
  }
}

function toPublicDemoLedgerConfig(state: DemoState): ErpLedgerStreamPublicConfig {
  ensureLedgerDefaults(state);
  const secret = getDemoSigningSecret();
  return {
    ...state.ledgerConfig,
    hasSecret: secret.length > 0,
    secretHint: maskSecretValue(secret),
  };
}

async function transmitDemoEnvelope(
  state: DemoState,
  envelope: ErpLedgerStreamEnvelope
): Promise<{
  status: StreamDeliveryStatus;
  httpStatus: number | null;
  inboxId: string | null;
  journalEntryId: string | null;
  errorMessage: string | null;
}> {
  const baseUrl = normalizeLedgerBaseUrl(state.ledgerConfig.ledgerUrl);
  const secret = getDemoSigningSecret();
  if (!baseUrl) {
    return {
      status: 'failed',
      httpStatus: null,
      inboxId: null,
      journalEntryId: null,
      errorMessage: 'Ledger Base URL is empty',
    };
  }
  if (!secret) {
    return {
      status: 'queued',
      httpStatus: null,
      inboxId: null,
      journalEntryId: null,
      errorMessage: 'HMAC signing secret missing; event queued in session outbox',
    };
  }
  if (!envelope.tenant_id || envelope.tenant_id === 'unconfigured-tenant') {
    return {
      status: 'queued',
      httpStatus: null,
      inboxId: null,
      journalEntryId: null,
      errorMessage: 'Workspace Tenant ID missing; event queued in session outbox',
    };
  }

  try {
    const rawBody = JSON.stringify(envelope);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = await signBrowserStreamPayload(timestamp, rawBody, secret);

    const response = await globalThis.fetch(`${baseUrl}/api/v1/streams/events`, {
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
      typeof body.message === 'string' && body.message.trim()
        ? body.message
        : `Ledger rejected event (HTTP ${response.status})`;
    return { status: 'failed', httpStatus: response.status, inboxId, journalEntryId, errorMessage };
  } catch (err: unknown) {
    return {
      status: 'failed',
      httpStatus: null,
      inboxId: null,
      journalEntryId: null,
      errorMessage: err instanceof Error ? err.message : 'Unable to reach Legacya Ledger',
    };
  }
}

async function enqueueDemoLedgerEnvelope(
  state: DemoState,
  envelope: ErpLedgerStreamEnvelope
): Promise<ErpStreamOutboxRecord> {
  ensureLedgerDefaults(state);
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

  state.ledgerOutbox = [record, ...state.ledgerOutbox].slice(0, 50);

  if (!state.ledgerConfig.enabled) {
    record.errorMessage = 'Stream producer disabled; event held in session outbox';
    saveState(state);
    return { ...record };
  }

  record.status = 'sending';
  record.attempts = 1;
  const result = await transmitDemoEnvelope(state, envelope);
  record.status = result.status;
  record.httpStatus = result.httpStatus;
  record.inboxId = result.inboxId;
  record.journalEntryId = result.journalEntryId;
  record.errorMessage = result.errorMessage;
  record.updatedAt = new Date().toISOString();
  saveState(state);
  return { ...record };
}

// ---------------------------------------------------------------------------
// Domain Helpers
// ---------------------------------------------------------------------------

function computeStatus(currentQty: number, minQty: number, maxQty: number): StockStatus {
  if (currentQty * 2 <= minQty) return 'critical';
  if (currentQty < minQty) return 'low';
  if (currentQty > maxQty) return 'overstock';
  return 'ok';
}

const STATUS_ORDER: Record<StockStatus, number> = {
  critical: 0,
  low: 1,
  ok: 2,
  overstock: 3,
};

const TYPE_COLORS: Record<string, string> = {
  receive: '#10B981',
  issue: '#9CA3AF',
  transfer: '#3B82F6',
  adjust: '#D6BA73',
};

function toPublicUser(u: DemoUserRecord): User {
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    role: u.role,
    createdAt: u.createdAt,
    updatedAt: u.updatedAt,
  };
}

function toApiProduct(p: DemoProductRecord): ApiProduct {
  const s = computeStatus(p.currentQty, p.minQty, p.maxQty);
  return {
    id: p.id,
    sku: p.sku,
    name: p.name,
    currentQty: p.currentQty,
    minQty: p.minQty,
    maxQty: p.maxQty,
    unit: p.unit,
    locationZone: p.locationZone,
    locationRack: p.locationRack,
    locationBin: p.locationBin,
    status: s,
    stockStatus: s,
    updatedAt: p.updatedAt,
    category: { id: p.categoryId, name: p.categoryName },
  };
}

function toApiMovement(m: DemoMovementRecord, state: DemoState): ApiMovement {
  const prod = state.products.find((p) => p.id === m.productId);
  const op = m.operatorId ? state.users.find((u) => u.id === m.operatorId) : null;
  return {
    id: m.id,
    type: m.type,
    qty: m.qty,
    fromLocation: m.fromLocation,
    toLocation: m.toLocation,
    referenceId: m.referenceId,
    note: m.note,
    timestamp: m.timestamp,
    operatorId: m.operatorId,
    product: {
      id: prod?.id ?? m.productId,
      sku: prod?.sku ?? m.productId,
      name: prod?.name ?? 'Unknown Product',
    },
    operator: op ? { id: op.id, name: op.name } : null,
  };
}

function toApiOrder(po: DemoPORecord, state: DemoState): ApiPurchaseOrder {
  const productBySku = Object.fromEntries(state.products.map((p) => [p.sku, p]));
  const totalValue = po.lines.reduce((sum, l) => sum + l.orderedQty * l.unitCost, 0);
  return {
    id: po.id,
    supplierName: po.supplierName,
    status: po.status,
    expectedDelivery: po.expectedDelivery,
    createdAt: po.createdAt,
    totalValue: Math.round(totalValue * 100) / 100,
    lines: po.lines.map((l) => ({
      id: l.id,
      sku: l.sku,
      productName: productBySku[l.sku]?.name ?? null,
      orderedQty: l.orderedQty,
      receivedQty: l.receivedQty,
      unitCost: l.unitCost,
    })),
  };
}

function dayKey(date: Date): string {
  return date.toISOString().split('T')[0];
}

function dayLabel(date: Date): string {
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function last30Days(): Date[] {
  const days: Date[] = [];
  const now = new Date();
  for (let i = 29; i >= 0; i--) {
    const d = new Date(now);
    d.setDate(d.getDate() - i);
    days.push(d);
  }
  return days;
}

function parseBody(raw: unknown): Record<string, unknown> {
  if (!raw) return {};
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return {};
    }
  }
  if (typeof raw === 'object') {
    return raw as Record<string, unknown>;
  }
  return {};
}

function normalizeRequest(config: InternalAxiosRequestConfig): {
  method: string;
  path: string;
  query: Record<string, string>;
  body: Record<string, unknown>;
} {
  const method = (config.method ?? 'get').toLowerCase();
  const rawUrl = config.url ?? '/';
  const parsed = new URL(rawUrl, 'http://demo.inventoryos.local');

  let path = parsed.pathname;
  if (path === '/api') {
    path = '/';
  } else if (path.startsWith('/api/')) {
    path = path.slice(4);
  }
  if (path.length > 1 && path.endsWith('/')) {
    path = path.slice(0, -1);
  }

  const query: Record<string, string> = {};
  parsed.searchParams.forEach((val, key) => {
    query[key] = val;
  });

  if (config.params && typeof config.params === 'object') {
    for (const [key, val] of Object.entries(config.params as Record<string, unknown>)) {
      if (val !== undefined && val !== null) {
        query[key] = String(val);
      }
    }
  }

  return {
    method,
    path,
    query,
    body: parseBody(config.data),
  };
}

function respond<T>(
  config: InternalAxiosRequestConfig,
  status: number,
  data: T
): Promise<AxiosResponse<T>> {
  const response: AxiosResponse<T> = {
    data,
    status,
    statusText: status >= 400 ? 'Error' : 'OK',
    headers: new AxiosHeaders({ 'content-type': 'application/json' }),
    config,
  };

  if (status >= 400) {
    const msg =
      (data as unknown as { error?: string })?.error ?? `Request failed with status code ${status}`;
    const code = status >= 500 ? 'ERR_BAD_RESPONSE' : 'ERR_BAD_REQUEST';
    return Promise.reject(new AxiosError(msg, code, config, null, response));
  }

  return Promise.resolve(response);
}

// ---------------------------------------------------------------------------
// Axios Demo Adapter
// ---------------------------------------------------------------------------

export const demoAdapter: AxiosAdapter = async (config) => {
  const state = ensureState();
  const { method, path, query, body } = normalizeRequest(config);

  // Health
  if (method === 'get' && path === '/health') {
    return respond(config, 200, { status: 'ok', db: 'demo_seed' });
  }

  // Auth: POST /auth/login
  if (method === 'post' && path === '/auth/login') {
    const email = String(body.email ?? '').trim().toLowerCase();
    const password = String(body.password ?? '');
    if (!email || !password) {
      return respond(config, 400, { error: 'Email and password required' });
    }
    const matched = state.users.find(
      (u) => u.email.toLowerCase() === email && u.password === password
    );
    if (!matched) {
      return respond(config, 401, { error: 'Invalid credentials' });
    }
    state.currentUserId = matched.id;
    saveState(state);
    return respond(config, 200, {
      token: DEMO_TOKEN,
      user: toPublicUser(matched),
    });
  }

  // Auth: POST /auth/logout
  if (method === 'post' && path === '/auth/logout') {
    return respond(config, 200, { ok: true });
  }

  // Auth: GET /auth/me
  if (method === 'get' && path === '/auth/me') {
    const current =
      state.users.find((u) => u.id === state.currentUserId) ?? state.users[0];
    if (!current) {
      return respond(config, 401, { error: 'Unauthorized' });
    }
    return respond(config, 200, toPublicUser(current));
  }

  // Products: GET /products
  if (method === 'get' && path === '/products') {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(Math.max(1, Number(query.limit) || 20), 100);
    const search = query.search?.trim().toLowerCase();
    const category = query.category?.trim();
    const status = query.status?.trim();
    const sortKey = query.sortKey || 'status';
    const sortDir = query.sortDir === 'desc' ? 'desc' : 'asc';

    let rows = state.products.map(toApiProduct);

    if (search) {
      rows = rows.filter(
        (p) =>
          p.sku.toLowerCase().includes(search) ||
          p.name.toLowerCase().includes(search)
      );
    }

    if (category && category !== 'all') {
      rows = rows.filter((p) => p.category?.name === category);
    }

    if (status && status !== 'all') {
      rows = rows.filter((p) => p.status === status);
    }

    rows.sort((a, b) => {
      let cmp = 0;
      switch (sortKey) {
        case 'sku':
          cmp = a.sku.localeCompare(b.sku);
          break;
        case 'name':
          cmp = a.name.localeCompare(b.name);
          break;
        case 'category':
          cmp = (a.category?.name ?? '').localeCompare(b.category?.name ?? '');
          break;
        case 'currentQty':
          cmp = a.currentQty - b.currentQty;
          break;
        default:
          cmp = STATUS_ORDER[a.status] - STATUS_ORDER[b.status];
      }
      return sortDir === 'desc' ? -cmp : cmp;
    });

    const total = rows.length;
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const data = rows.slice((page - 1) * limit, page * limit);

    const payload: ProductsResponse = { data, total, page, limit, totalPages };
    return respond(config, 200, payload);
  }

  // Products: GET /products/:id/movements
  const prodMovMatch = path.match(/^\/products\/([^/]+)\/movements$/);
  if (method === 'get' && prodMovMatch) {
    const productId = decodeURIComponent(prodMovMatch[1]);
    const limit = Math.min(Math.max(1, Number(query.limit) || 50), 200);
    const offset = Math.max(0, Number(query.offset) || 0);

    const matching = state.movements
      .filter((m) => m.productId === productId)
      .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());

    const payload: MovementsResponse = {
      data: matching.slice(offset, offset + limit).map((m) => toApiMovement(m, state)),
      total: matching.length,
      limit,
      offset,
    };
    return respond(config, 200, payload);
  }

  // Products: GET /products/:id
  const prodMatch = path.match(/^\/products\/([^/]+)$/);
  if (method === 'get' && prodMatch) {
    const productId = decodeURIComponent(prodMatch[1]);
    const found = state.products.find((p) => p.id === productId);
    if (!found) {
      return respond(config, 404, { error: 'Product not found' });
    }
    return respond(config, 200, toApiProduct(found));
  }

  // Movements: GET /movements
  if (method === 'get' && path === '/movements') {
    const productId = query.productId?.trim();
    const limit = Math.min(Math.max(1, Number(query.limit) || 50), 200);
    const offset = Math.max(0, Number(query.offset) || 0);

    const filtered = state.movements
      .filter((m) => (productId ? m.productId === productId : true))
      .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());

    const payload: MovementsResponse = {
      data: filtered.slice(offset, offset + limit).map((m) => toApiMovement(m, state)),
      total: filtered.length,
      limit,
      offset,
    };
    return respond(config, 200, payload);
  }

  // Movements: POST /movements
  if (method === 'post' && path === '/movements') {
    const type = body.type as MovementType | undefined;
    const productId = String(body.productId ?? '').trim();
    const qty = Number(body.qty);

    if (!type || !['receive', 'issue', 'transfer', 'adjust'].includes(type)) {
      return respond(config, 400, { error: 'Invalid movement type' });
    }
    if (!productId || !Number.isInteger(qty) || qty === 0) {
      return respond(config, 400, { error: 'Quantity must be a non-zero integer' });
    }

    const product = state.products.find((p) => p.id === productId);
    if (!product) {
      return respond(config, 404, { error: 'Product not found' });
    }

    const delta =
      type === 'receive' ? Math.abs(qty) :
      type === 'issue'   ? -Math.abs(qty) :
      type === 'adjust'  ? qty :
      0;

    if (product.currentQty + delta < 0) {
      return respond(config, 422, {
        error: `Insufficient stock for movement (available: ${product.currentQty})`,
      });
    }

    const nowIso = new Date().toISOString();
    state.seq += 1;
    const newMov: DemoMovementRecord = {
      id: `mov-demo-${state.seq}`,
      type,
      productId,
      qty,
      fromLocation: typeof body.fromLocation === 'string' ? body.fromLocation : null,
      toLocation: typeof body.toLocation === 'string' ? body.toLocation : null,
      operatorId: state.currentUserId,
      referenceId: typeof body.referenceId === 'string' ? body.referenceId : '',
      note: typeof body.note === 'string' ? body.note : null,
      timestamp: nowIso,
    };

    if (delta !== 0) {
      product.currentQty += delta;
      product.updatedAt = nowIso;
    }

    state.movements.unshift(newMov);
    ensureLedgerDefaults(state);
    if (
      (type === 'issue' || (type === 'adjust' && qty < 0)) &&
      (state.ledgerConfig.enabled || state.ledgerConfig.tenantId)
    ) {
      const cogsEnv = buildBrowserCogsEnvelope({
        tenantId: state.ledgerConfig.tenantId || 'unconfigured-tenant',
        movementId: newMov.id,
        movementType: type === 'issue' ? 'issue' : 'adjust',
        sku: product.sku,
        productName: product.name,
        qty: Math.abs(qty),
        unitCost: product.costPrice,
        idrMultiplier: state.ledgerConfig.idrMultiplier,
      });
      await enqueueDemoLedgerEnvelope(state, cogsEnv);
    }
    saveState(state);

    return respond(config, 201, toApiMovement(newMov, state));
  }

  // Orders: GET /orders
  if (method === 'get' && path === '/orders') {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(Math.max(1, Number(query.limit) || 20), 100);
    const status = query.status?.trim();
    const productId = query.productId?.trim();
    const targetSku = productId
      ? state.products.find((p) => p.id === productId)?.sku
      : undefined;

    let filtered = [...state.orders];
    if (status && status !== 'all') {
      filtered = filtered.filter((po) => po.status === status);
    }
    if (productId) {
      filtered = filtered.filter((po) =>
        po.lines.some(
          (l) => l.productId === productId || (targetSku !== undefined && l.sku === targetSku)
        )
      );
    }

    filtered.sort(
      (a, b) => new Date(a.expectedDelivery).getTime() - new Date(b.expectedDelivery).getTime()
    );

    const total = filtered.length;
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const data = filtered.slice((page - 1) * limit, page * limit).map((po) => toApiOrder(po, state));

    const payload: OrdersResponse = { data, total, page, limit, totalPages };
    return respond(config, 200, payload);
  }

  // Orders: POST /orders
  if (method === 'post' && path === '/orders') {
    const supplierName = String(body.supplierName ?? '').trim();
    const expectedDelivery = String(body.expectedDelivery ?? '').trim();
    const rawLines = Array.isArray(body.lines) ? body.lines : [];

    if (!supplierName || !expectedDelivery || rawLines.length === 0) {
      return respond(config, 400, { error: 'Supplier, expectedDelivery, and lines are required' });
    }

    state.seq += 1;
    const poId = `po-demo-${state.seq}`;
    const nowIso = new Date().toISOString();
    const skuToId = Object.fromEntries(state.products.map((p) => [p.sku, p.id]));

    const lines: DemoPOLineRecord[] = rawLines.map((item, idx) => {
      const rec = item as Record<string, unknown>;
      const sku = String(rec.sku ?? '');
      return {
        id: `${poId}-line-${idx + 1}`,
        sku,
        productId: skuToId[sku] ?? null,
        orderedQty: Math.max(1, Number(rec.orderedQty) || 1),
        receivedQty: 0,
        unitCost: Math.max(0, Number(rec.unitCost) || 0),
      };
    });

    const rawStatus = body.status as DemoPORecord['status'] | undefined;
    const newPO: DemoPORecord = {
      id: poId,
      supplierName,
      status:
        rawStatus && ['draft', 'confirmed', 'partial', 'received'].includes(rawStatus)
          ? rawStatus
          : 'confirmed',
      expectedDelivery: new Date(expectedDelivery).toISOString(),
      createdAt: nowIso,
      updatedAt: nowIso,
      note: typeof body.note === 'string' ? body.note : null,
      lines,
    };

    state.orders.unshift(newPO);
    saveState(state);
    return respond(config, 201, toApiOrder(newPO, state));
  }

  // Orders: PATCH or POST /orders/:id/receive
  const orderReceiveMatch = path.match(/^\/orders\/([^/]+)\/receive$/);
  if ((method === 'patch' || method === 'post') && orderReceiveMatch) {
    const poId = decodeURIComponent(orderReceiveMatch[1]);
    const po = state.orders.find((o) => o.id === poId);
    if (!po) {
      return respond(config, 404, { error: 'Purchase order not found' });
    }
    if (po.status !== 'confirmed' && po.status !== 'partial') {
      return respond(config, 422, { error: 'PO is not in a receivable state' });
    }

    const inputLines = Array.isArray(body.lines) ? body.lines : [];
    if (inputLines.length === 0) {
      return respond(config, 400, { error: 'At least one line is required' });
    }

    const nowIso = new Date().toISOString();
    const receivedBatch: Array<{ sku: string; name: string; qty: number; unitCost: number }> = [];
    let firstMovId = '';
    for (const rawLine of inputLines) {
      const entry = rawLine as Record<string, unknown>;
      const lineId = String(entry.lineId ?? '');
      const actualQty = Math.floor(Number(entry.actualQty) || 0);
      const note = typeof entry.note === 'string' ? entry.note : null;

      if (!lineId || actualQty <= 0) continue;
      const targetLine = po.lines.find((l) => l.id === lineId);
      if (!targetLine) continue;

      const remaining = targetLine.orderedQty - targetLine.receivedQty;
      const qty = Math.min(actualQty, remaining);
      if (qty <= 0) continue;

      const prod = state.products.find((p) => p.sku === targetLine.sku);
      if (!prod) continue;

      targetLine.receivedQty += qty;
      prod.currentQty += qty;
      prod.updatedAt = nowIso;

      state.seq += 1;
      const movId = `mov-demo-${state.seq}`;
      if (!firstMovId) firstMovId = movId;
      state.movements.unshift({
        id: movId,
        type: 'receive',
        productId: prod.id,
        qty,
        fromLocation: null,
        toLocation: `${prod.locationZone}-${prod.locationRack}-${prod.locationBin}`,
        operatorId: state.currentUserId,
        referenceId: po.id,
        note,
        timestamp: nowIso,
      });
      receivedBatch.push({
        sku: prod.sku,
        name: prod.name,
        qty,
        unitCost: targetLine.unitCost,
      });
    }

    const allReceived = po.lines.every((l) => l.receivedQty >= l.orderedQty);
    const anyReceived = po.lines.some((l) => l.receivedQty > 0);
    po.status = allReceived ? 'received' : anyReceived ? 'partial' : 'confirmed';
    po.updatedAt = nowIso;

    ensureLedgerDefaults(state);
    if (
      receivedBatch.length > 0 &&
      (state.ledgerConfig.enabled || state.ledgerConfig.tenantId)
    ) {
      const poEnv = buildBrowserPoReceivedEnvelope({
        tenantId: state.ledgerConfig.tenantId || 'unconfigured-tenant',
        poId: po.id,
        receiptBatchRef: firstMovId || String(state.seq),
        supplierName: po.supplierName,
        lines: receivedBatch,
        idrMultiplier: state.ledgerConfig.idrMultiplier,
        ppnRate: state.ledgerConfig.ppnRate,
      });
      await enqueueDemoLedgerEnvelope(state, poEnv);
    }

    saveState(state);
    return respond(config, 200, toApiOrder(po, state));
  }

  // Orders: GET /orders/:id
  const orderDetailMatch = path.match(/^\/orders\/([^/]+)$/);
  if (method === 'get' && orderDetailMatch) {
    const poId = decodeURIComponent(orderDetailMatch[1]);
    const po = state.orders.find((o) => o.id === poId);
    if (!po) {
      return respond(config, 404, { error: 'Purchase order not found' });
    }
    return respond(config, 200, toApiOrder(po, state));
  }

  // Suppliers: GET /suppliers
  if (method === 'get' && path === '/suppliers') {
    const sorted = [...state.suppliers].sort((a, b) => a.name.localeCompare(b.name));
    const data: ApiSupplier[] = sorted.map((s) => {
      const supplierOrders = state.orders.filter((o) => o.supplierName === s.name);
      const activeOrders = supplierOrders.filter(
        (o) => o.status === 'confirmed' || o.status === 'partial'
      ).length;
      const lastReceived = supplierOrders
        .filter((o) => o.status === 'received')
        .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())[0];

      return {
        id: s.id,
        name: s.name,
        leadTimeDays: s.leadTimeDays,
        reliabilityScore: s.reliabilityScore,
        activeOrders,
        lastDelivery: lastReceived ? lastReceived.updatedAt : null,
      };
    });
    return respond(config, 200, data);
  }

  // Alerts: GET /dashboard/alerts or GET /alerts
  if (method === 'get' && (path === '/dashboard/alerts' || path === '/alerts')) {
    const nowIso = new Date().toISOString();
    const alerts = [...state.products]
      .sort((a, b) => a.sku.localeCompare(b.sku))
      .map((p) => ({ ...p, status: computeStatus(p.currentQty, p.minQty, p.maxQty) }))
      .filter((p) => p.status === 'critical' || p.status === 'low')
      .map((p) => ({
        id: `alert-${p.id}`,
        severity: p.status === 'critical' ? ('critical' as const) : ('warning' as const),
        type: 'low_stock' as const,
        message:
          p.status === 'critical'
            ? `${p.sku} below critical threshold - ${p.currentQty} units remaining (min: ${p.minQty})`
            : `${p.sku} approaching reorder point - ${p.currentQty} units (min: ${p.minQty})`,
        productId: p.id,
        sku: p.sku,
        name: p.name,
        currentQty: p.currentQty,
        minQty: p.minQty,
        timestamp: nowIso,
      }));
    return respond(config, 200, alerts);
  }

  // Dashboard Stats: GET /dashboard/stats
  if (method === 'get' && path === '/dashboard/stats') {
    const now = new Date();
    const todayStart = new Date(now);
    todayStart.setHours(0, 0, 0, 0);
    const tomorrowStart = new Date(todayStart);
    tomorrowStart.setDate(tomorrowStart.getDate() + 1);
    const thirtyDaysAgo = new Date(now);
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

    const totalStockValue = state.products.reduce(
      (sum, p) => sum + p.currentQty * p.costPrice,
      0
    );

    const criticalCount = state.products.filter(
      (p) => p.currentQty <= p.maxQty && p.currentQty * 2 <= p.minQty
    ).length;
    const lowCount = state.products.filter(
      (p) => p.currentQty <= p.maxQty && p.currentQty < p.minQty && p.currentQty * 2 > p.minQty
    ).length;

    const costByProductId = Object.fromEntries(
      state.products.map((p) => [p.id, p.costPrice])
    );
    const valueByDay: Record<string, number> = {};
    for (const mov of state.movements) {
      const ts = new Date(mov.timestamp);
      if (mov.type === 'receive' && ts >= thirtyDaysAgo) {
        const key = dayKey(ts);
        valueByDay[key] =
          (valueByDay[key] ?? 0) + mov.qty * (costByProductId[mov.productId] ?? 0);
      }
    }

    const dailyInboundValue = last30Days().map((day) => ({
      date: dayLabel(day),
      value: Math.round((valueByDay[dayKey(day)] ?? 0) * 100) / 100,
    }));

    const inboundToday = state.orders.filter((po) => {
      if (po.status !== 'confirmed' && po.status !== 'partial') return false;
      const due = new Date(po.expectedDelivery);
      return due >= todayStart && due < tomorrowStart;
    }).length;

    const outboundToday = state.movements.filter(
      (mov) => mov.type === 'issue' && new Date(mov.timestamp) >= todayStart
    ).length;

    const payload: DashboardStats = {
      totalStockValue: Math.round(totalStockValue * 100) / 100,
      criticalCount,
      lowCount,
      dailyInboundValue,
      inboundToday,
      outboundToday,
    };
    return respond(config, 200, payload);
  }

  // Analytics Stats: GET /analytics/stats or GET /analytics
  if (method === 'get' && (path === '/analytics/stats' || path === '/analytics')) {
    const thirtyDaysAgo = new Date();
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

    let ok = 0;
    let low = 0;
    let critical = 0;
    let overstock = 0;
    const catCounts: Record<string, number> = {};

    for (const p of state.products) {
      catCounts[p.categoryName] = (catCounts[p.categoryName] ?? 0) + 1;
      if (p.currentQty > p.maxQty) overstock++;
      else if (p.currentQty * 2 <= p.minQty) critical++;
      else if (p.currentQty < p.minQty) low++;
      else ok++;
    }

    const categoryBreakdown = Object.entries(catCounts)
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

    const recentMovements = state.movements.filter(
      (m) => new Date(m.timestamp) >= thirtyDaysAgo
    );

    const countByDay: Record<string, number> = {};
    const typeCounts: Record<string, number> = {};
    for (const mv of recentMovements) {
      const key = dayKey(new Date(mv.timestamp));
      countByDay[key] = (countByDay[key] ?? 0) + 1;
      typeCounts[mv.type] = (typeCounts[mv.type] ?? 0) + 1;
    }

    const dailyMovements = last30Days().map((day) => ({
      date: dayLabel(day),
      count: countByDay[dayKey(day)] ?? 0,
    }));

    const movementTypeBreakdown = Object.entries(typeCounts).map(([name, value]) => ({
      name: name.charAt(0).toUpperCase() + name.slice(1),
      value,
      fill: TYPE_COLORS[name] ?? '#6B7280',
    }));

    const movesByProduct: Record<string, number> = {};
    for (const mv of state.movements) {
      movesByProduct[mv.productId] = (movesByProduct[mv.productId] ?? 0) + 1;
    }

    const productMap = Object.fromEntries(state.products.map((p) => [p.id, p]));
    const topSKUs = Object.entries(movesByProduct)
      .filter(([id]) => Boolean(productMap[id]))
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([id, count]) => ({
        sku: productMap[id].sku,
        name: productMap[id].name,
        count,
      }));

    const now = new Date();
    const openPOs = state.orders.filter(
      (o) => o.status === 'confirmed' || o.status === 'partial'
    ).length;
    const overduePOs = state.orders.filter(
      (o) =>
        (o.status === 'confirmed' || o.status === 'partial') &&
        new Date(o.expectedDelivery) < now
    ).length;

    const payload: AnalyticsStats = {
      totalSKUs: state.products.length,
      categoryBreakdown,
      stockStatusCounts: { ok, low, critical, overstock },
      openPOs,
      overduePOs,
      totalMovements: state.movements.length,
      dailyMovements,
      movementTypeBreakdown,
      topSKUs,
    };
    return respond(config, 200, payload);
  }

  // Settings: GET /settings, PATCH /settings, PUT /settings
  if (path === '/settings') {
    if (method === 'get') {
      return respond(config, 200, { ...state.settings });
    }
    if (method === 'patch' || method === 'put') {
      const next: AppSettings = {
        warehouseName:
          typeof body.warehouseName === 'string'
            ? body.warehouseName
            : state.settings.warehouseName,
        warehouseCode:
          typeof body.warehouseCode === 'string'
            ? body.warehouseCode
            : state.settings.warehouseCode,
        timezone:
          typeof body.timezone === 'string' ? body.timezone : state.settings.timezone,
        currency:
          typeof body.currency === 'string' ? body.currency : state.settings.currency,
        lowStockPct:
          typeof body.lowStockPct === 'number'
            ? body.lowStockPct
            : state.settings.lowStockPct,
        overstockPct:
          typeof body.overstockPct === 'number'
            ? body.overstockPct
            : state.settings.overstockPct,
        movementLogLimit:
          typeof body.movementLogLimit === 'number'
            ? body.movementLogLimit
            : state.settings.movementLogLimit,
      };
      state.settings = next;
      saveState(state);
      return respond(config, 200, { ...next });
    }
  }

  // Users: GET /users & POST /users
  if (path === '/users') {
    if (method === 'get') {
      return respond(config, 200, state.users.map(toPublicUser));
    }
    if (method === 'post') {
      const email = String(body.email ?? '').trim();
      const name = String(body.name ?? '').trim();
      const password = String(body.password ?? '');
      const role = (body.role as UserRole | undefined) ?? 'STAFF';

      if (!email || !name || !password) {
        return respond(config, 400, { error: 'Email, name, and password are required' });
      }
      if (!['ADMIN', 'MANAGER', 'STAFF'].includes(role)) {
        return respond(config, 400, { error: 'Invalid role' });
      }
      if (state.users.some((u) => u.email.toLowerCase() === email.toLowerCase())) {
        return respond(config, 409, { error: 'Email already in use' });
      }

      state.seq += 1;
      const nowIso = new Date().toISOString();
      const created: DemoUserRecord = {
        id: `usr-demo-${state.seq}`,
        email,
        name,
        role,
        password,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      state.users.push(created);
      saveState(state);
      return respond(config, 201, toPublicUser(created));
    }
  }

  // Users: PATCH /users/:id/role or PATCH /users/:id
  const userRoleMatch = path.match(/^\/users\/([^/]+)(?:\/role)?$/);
  if (method === 'patch' && userRoleMatch) {
    const userId = decodeURIComponent(userRoleMatch[1]);
    const role = body.role as UserRole | undefined;
    if (!role || !['ADMIN', 'MANAGER', 'STAFF'].includes(role)) {
      return respond(config, 400, { error: 'Invalid role' });
    }
    const target = state.users.find((u) => u.id === userId);
    if (!target) {
      return respond(config, 404, { error: 'User not found' });
    }
    target.role = role;
    target.updatedAt = new Date().toISOString();
    saveState(state);
    return respond(config, 200, toPublicUser(target));
  }

  // Integrations: /integrations/ledger-stream*
  if (path === '/integrations/ledger-stream' && method === 'get') {
    ensureLedgerDefaults(state);
    return respond(config, 200, {
      config: toPublicDemoLedgerConfig(state),
      outbox: [...state.ledgerOutbox],
    });
  }

  if (path === '/integrations/ledger-stream/config' && method === 'put') {
    ensureLedgerDefaults(state);
    const currentUser =
      state.users.find((u) => u.id === state.currentUserId) ?? state.users[0];
    if (currentUser && currentUser.role !== 'ADMIN') {
      return respond(config, 403, { error: 'Forbidden' });
    }
    if (typeof body.enabled === 'boolean') {
      state.ledgerConfig.enabled = body.enabled;
    }
    if (typeof body.ledgerUrl === 'string' && body.ledgerUrl.trim()) {
      state.ledgerConfig.ledgerUrl = normalizeLedgerBaseUrl(body.ledgerUrl);
    }
    if (typeof body.tenantId === 'string') {
      state.ledgerConfig.tenantId = body.tenantId.trim();
    }
    if (typeof body.idrMultiplier === 'number' && body.idrMultiplier >= 1) {
      state.ledgerConfig.idrMultiplier = Math.round(body.idrMultiplier);
    }
    if (typeof body.ppnRate === 'number' && body.ppnRate >= 0 && body.ppnRate <= 1) {
      state.ledgerConfig.ppnRate = body.ppnRate;
    }
    if (typeof body.signingSecret === 'string' && body.signingSecret.trim()) {
      setDemoSigningSecret(body.signingSecret);
    }
    saveState(state);
    return respond(config, 200, {
      config: toPublicDemoLedgerConfig(state),
      outbox: [...state.ledgerOutbox],
    });
  }

  if (path === '/integrations/ledger-stream/ping' && method === 'post') {
    ensureLedgerDefaults(state);
    const baseUrl = normalizeLedgerBaseUrl(state.ledgerConfig.ledgerUrl);
    if (!baseUrl) {
      return respond(config, 200, { ok: false, service: '', message: 'Ledger Base URL is empty' });
    }
    try {
      const res = await globalThis.fetch(`${baseUrl}/api/v1/health`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (res.ok && data.status === 'ok') {
        const svc = typeof data.service === 'string' ? data.service : 'legacya-ledger';
        return respond(config, 200, {
          ok: true,
          service: svc,
          message: `Connected to ${svc} (${baseUrl})`,
        });
      }
      return respond(config, 200, {
        ok: false,
        service: '',
        message: `Unexpected health response (HTTP ${res.status})`,
      });
    } catch (err: unknown) {
      return respond(config, 200, {
        ok: false,
        service: '',
        message: err instanceof Error ? err.message : 'Unable to reach Legacya Ledger',
      });
    }
  }

  if (path === '/integrations/ledger-stream/test' && method === 'post') {
    ensureLedgerDefaults(state);
    const kind: ErpLedgerEventType =
      body.eventType === 'inventory.cogs_posted' ? 'inventory.cogs_posted' : 'po.received';
    const suffix = Date.now().toString().slice(-6);
    const env =
      kind === 'po.received'
        ? buildBrowserPoReceivedEnvelope({
            tenantId: state.ledgerConfig.tenantId || 'unconfigured-tenant',
            poId: `po-demo-test-${suffix}`,
            receiptBatchRef: '01',
            supplierName: 'TechVault Distributors',
            idrMultiplier: state.ledgerConfig.idrMultiplier,
            ppnRate: state.ledgerConfig.ppnRate,
            lines: [{ sku: 'ELEC-SSD-001', name: '2TB NVMe SSD', qty: 2, unitCost: 145 }],
          })
        : buildBrowserCogsEnvelope({
            tenantId: state.ledgerConfig.tenantId || 'unconfigured-tenant',
            movementId: `mov-demo-test-${suffix}`,
            movementType: 'issue',
            sku: 'PRPH-KBD-001',
            productName: 'Mechanical Keyboard TKL',
            qty: 2,
            unitCost: 80,
            idrMultiplier: state.ledgerConfig.idrMultiplier,
          });
    const record = await enqueueDemoLedgerEnvelope(state, env);
    return respond(config, 201, { record, outbox: [...state.ledgerOutbox] });
  }

  if (path === '/integrations/ledger-stream/retry' && method === 'post') {
    ensureLedgerDefaults(state);
    const targetId = typeof body.id === 'string' && body.id.trim() ? body.id.trim() : null;
    const targets = targetId
      ? state.ledgerOutbox.filter((r) => r.id === targetId)
      : state.ledgerOutbox.filter((r) => r.status === 'queued' || r.status === 'failed');

    for (const rec of targets) {
      if (rec.envelope.tenant_id === 'unconfigured-tenant' && state.ledgerConfig.tenantId) {
        rec.envelope = { ...rec.envelope, tenant_id: state.ledgerConfig.tenantId };
      }
      rec.status = 'sending';
      rec.attempts += 1;
      const result = await transmitDemoEnvelope(state, rec.envelope);
      rec.status = result.status;
      rec.httpStatus = result.httpStatus;
      rec.inboxId = result.inboxId;
      rec.journalEntryId = result.journalEntryId;
      rec.errorMessage = result.errorMessage;
      rec.updatedAt = new Date().toISOString();
    }
    saveState(state);
    return respond(config, 200, { outbox: [...state.ledgerOutbox] });
  }

  if (path === '/integrations/ledger-stream/delivered' && method === 'delete') {
    ensureLedgerDefaults(state);
    state.ledgerOutbox = state.ledgerOutbox.filter(
      (r) => r.status === 'queued' || r.status === 'failed'
    );
    saveState(state);
    return respond(config, 200, { outbox: [...state.ledgerOutbox] });
  }

  return respond(config, 404, { error: `Demo route not found: ${method.toUpperCase()} ${path}` });
};
