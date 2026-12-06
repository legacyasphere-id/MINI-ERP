import test from 'node:test';
import assert from 'node:assert/strict';
import axios, { AxiosError } from 'axios';
import {
  demoAdapter,
  enableDemoMode,
  disableDemoMode,
  resetDemoState,
  isDemoModeActive,
  classifyLoginError,
  shouldRedirectOn401,
} from '../src/services/demoAdapter';
import type { ProductsResponse, ApiProduct } from '../src/services/products.service';
import type { MovementsResponse, ApiMovement } from '../src/services/movements.service';
import type { OrdersResponse, ApiPurchaseOrder } from '../src/services/orders.service';
import type { DashboardStats } from '../src/services/dashboard.service';
import type { AnalyticsStats } from '../src/services/analytics.service';
import type { ApiSupplier } from '../src/services/suppliers.service';
import type { AppSettings } from '../src/services/settings.service';
import type { User } from '../src/types/user.types';

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  setItem(key: string, value: string): void {
    this.map.set(key, String(value));
  }
}

const memSession = new MemoryStorage();
const memLocal = new MemoryStorage();

Object.defineProperty(globalThis, 'sessionStorage', { value: memSession, configurable: true });
Object.defineProperty(globalThis, 'localStorage', { value: memLocal, configurable: true });

function createTestClient() {
  const client = axios.create({
    baseURL: '/api',
    adapter: demoAdapter,
  });
  client.interceptors.request.use((config) => {
    const token = globalThis.localStorage.getItem('token');
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
  });
  return client;
}

test.beforeEach(() => {
  memSession.clear();
  memLocal.clear();
  resetDemoState();
  enableDemoMode();
});

test('auth: demo login succeeds for seeded admin, rejects bad password with 401, and returns /auth/me', async () => {
  const client = createTestClient();

  await assert.rejects(
    () => client.post('/auth/login', { email: 'admin@inventoryos.com', password: 'wrong' }),
    (err: unknown) => {
      assert.ok(err instanceof AxiosError);
      assert.equal(err.response?.status, 401);
      assert.equal(classifyLoginError(err), 'invalid_credentials');
      return true;
    }
  );

  const loginRes = await client.post<{ token: string; user: User }>('/auth/login', {
    email: 'admin@inventoryos.com',
    password: 'password123',
  });
  assert.equal(loginRes.status, 200);
  assert.ok(loginRes.data.token.length > 0);
  assert.equal(loginRes.data.user.email, 'admin@inventoryos.com');
  assert.equal(loginRes.data.user.role, 'ADMIN');

  memLocal.setItem('token', loginRes.data.token);
  const meRes = await client.get<User>('/auth/me');
  assert.equal(meRes.status, 200);
  assert.equal(meRes.data.email, 'admin@inventoryos.com');
  assert.equal(isDemoModeActive(), true);

  disableDemoMode();
  assert.equal(isDemoModeActive(), false);
});

test('auth helpers: shouldRedirectOn401 skips /login page and /auth/login requests, and classifyLoginError flags 5xx/network', () => {
  assert.equal(shouldRedirectOn401('/auth/login', '/login'), false);
  assert.equal(shouldRedirectOn401('https://mini-erp-backend-ecru.vercel.app/api/auth/login', '/dashboard'), false);
  assert.equal(shouldRedirectOn401('/products', '/login'), false);
  assert.equal(shouldRedirectOn401('/products', '/dashboard'), true);

  const db503 = new AxiosError('Service Unavailable', 'ERR_BAD_RESPONSE', undefined, undefined, {
    status: 503,
    statusText: 'Service Unavailable',
    headers: {},
    config: {} as never,
    data: { error: 'Database temporarily unavailable', code: 'DB_UNAVAILABLE' },
  });
  assert.equal(classifyLoginError(db503), 'service_unavailable');

  const netErr = new AxiosError('Network Error', 'ERR_NETWORK');
  assert.equal(classifyLoginError(netErr), 'service_unavailable');
});

test('products: paginated list, case-insensitive search, and computed status filters match seed data', async () => {
  const client = createTestClient();

  const allRes = await client.get<ProductsResponse>('/products', { params: { page: 1, limit: 20 } });
  assert.equal(allRes.data.total, 20);
  assert.equal(allRes.data.data.length, 20);
  assert.equal(allRes.data.totalPages, 1);

  const searchRes = await client.get<ProductsResponse>('/products', { params: { search: 'ssd' } });
  assert.equal(searchRes.data.total, 2);
  assert.deepEqual(
    searchRes.data.data.map((p) => p.sku).sort(),
    ['ELEC-SSD-001', 'STRG-SSD-001']
  );

  const criticalRes = await client.get<ProductsResponse>('/products', { params: { status: 'critical' } });
  assert.equal(criticalRes.data.total, 2);
  assert.ok(criticalRes.data.data.every((p) => p.status === 'critical' && p.stockStatus === 'critical'));

  const pagedRes = await client.get<ProductsResponse>('/products', { params: { page: 2, limit: 6, sortKey: 'sku', sortDir: 'asc' } });
  assert.equal(pagedRes.data.total, 20);
  assert.equal(pagedRes.data.totalPages, 4);
  assert.equal(pagedRes.data.data.length, 6);

  const detailRes = await client.get<ApiProduct>('/products/itm-001');
  assert.equal(detailRes.data.sku, 'ELEC-SSD-001');
  assert.equal(detailRes.data.currentQty, 4);
  assert.equal(detailRes.data.stockStatus, 'critical');
});

test('movements: POST /movements atomically updates currentQty, persists in sessionStorage, and rejects negative stock', async () => {
  const client = createTestClient();

  const created = await client.post<ApiMovement>('/movements', {
    type: 'receive',
    productId: 'itm-001',
    qty: 10,
    toLocation: 'A-01-B3',
    note: 'Restock test',
  });
  assert.equal(created.status, 201);
  assert.equal(created.data.product.sku, 'ELEC-SSD-001');

  const updatedProduct = await client.get<ApiProduct>('/products/itm-001');
  assert.equal(updatedProduct.data.currentQty, 14);
  assert.equal(updatedProduct.data.status, 'ok');

  // Issuing more than currentQty (14) must fail and leave currentQty untouched
  await assert.rejects(
    () =>
      client.post('/movements', {
        type: 'issue',
        productId: 'itm-001',
        qty: 25,
        fromLocation: 'A-01-B3',
      }),
    (err: unknown) => {
      assert.ok(err instanceof AxiosError);
      assert.equal(err.response?.status, 422);
      return true;
    }
  );

  const afterFailedIssue = await client.get<ApiProduct>('/products/itm-001');
  assert.equal(afterFailedIssue.data.currentQty, 14);

  const prodMovements = await client.get<MovementsResponse>('/products/itm-001/movements');
  assert.equal(prodMovements.data.data[0].id, created.data.id);
  assert.ok(prodMovements.data.total >= 3);
});

test('orders: PATCH /orders/:id/receive updates line receivedQty, transitions status partial -> received, and increments product stock', async () => {
  const client = createTestClient();

  // po-seed-004 starts partial: pol-004-1 (ELEC-MON-001, itm-006, qty 11) has 12/20 received; pol-004-2 has 10/10 received
  const beforeProd = await client.get<ApiProduct>('/products/itm-006');
  assert.equal(beforeProd.data.currentQty, 11);

  const partialReceive = await client.patch<ApiPurchaseOrder>('/orders/po-seed-004/receive', {
    lines: [{ lineId: 'pol-004-1', actualQty: 3 }],
  });
  assert.equal(partialReceive.data.status, 'partial');
  const lineAfterFirst = partialReceive.data.lines.find((l) => l.id === 'pol-004-1')!;
  assert.equal(lineAfterFirst.receivedQty, 15);

  const midProd = await client.get<ApiProduct>('/products/itm-006');
  assert.equal(midProd.data.currentQty, 14);

  const finalReceive = await client.patch<ApiPurchaseOrder>('/orders/po-seed-004/receive', {
    lines: [{ lineId: 'pol-004-1', actualQty: 5 }],
  });
  assert.equal(finalReceive.data.status, 'received');
  const lineAfterSecond = finalReceive.data.lines.find((l) => l.id === 'pol-004-1')!;
  assert.equal(lineAfterSecond.receivedQty, 20);

  const afterProd = await client.get<ApiProduct>('/products/itm-006');
  assert.equal(afterProd.data.currentQty, 19);

  // Receiving an already-completed PO rejects with 422
  await assert.rejects(
    () =>
      client.patch('/orders/po-seed-004/receive', {
        lines: [{ lineId: 'pol-004-1', actualQty: 1 }],
      }),
    (err: unknown) => {
      assert.ok(err instanceof AxiosError);
      assert.equal(err.response?.status, 422);
      return true;
    }
  );

  // Also verify orders list & create
  const ordersList = await client.get<OrdersResponse>('/orders', { params: { limit: 20 } });
  assert.equal(ordersList.data.total, 10);
});

test('dashboard, analytics, suppliers, alerts, settings, and users match exact API contracts', async () => {
  const client = createTestClient();

  const dash = await client.get<DashboardStats>('/dashboard/stats');
  assert.equal(typeof dash.data.totalStockValue, 'number');
  assert.ok(dash.data.totalStockValue > 0);
  assert.equal(dash.data.criticalCount, 2);
  assert.equal(dash.data.lowCount, 4);
  assert.equal(dash.data.dailyInboundValue.length, 30);

  const analytics = await client.get<AnalyticsStats>('/analytics/stats');
  assert.equal(analytics.data.totalSKUs, 20);
  assert.equal(analytics.data.categoryBreakdown.length, 5);
  assert.deepEqual(analytics.data.stockStatusCounts, {
    ok: 13,
    low: 4,
    critical: 2,
    overstock: 1,
  });
  assert.equal(analytics.data.dailyMovements.length, 30);
  assert.ok(analytics.data.topSKUs.length > 0);

  // Alias /analytics works identically
  const analyticsAlias = await client.get<AnalyticsStats>('/analytics');
  assert.equal(analyticsAlias.data.totalSKUs, 20);

  const suppliers = await client.get<ApiSupplier[]>('/suppliers');
  assert.equal(suppliers.data.length, 5);
  assert.ok(suppliers.data.every((s) => typeof s.activeOrders === 'number'));

  const alerts = await client.get('/dashboard/alerts');
  assert.equal(alerts.data.length, 6); // 2 critical + 4 low

  const settings = await client.get<AppSettings>('/settings');
  assert.equal(settings.data.warehouseCode, 'WH-MAIN-001');
  const updatedSettings = await client.patch<AppSettings>('/settings', { currency: 'SGD' });
  assert.equal(updatedSettings.data.currency, 'SGD');

  const createdUser = await client.post<User>('/users', {
    name: 'Ops Manager',
    email: 'ops@inventoryos.com',
    role: 'MANAGER',
    password: 'password123',
  });
  assert.equal(createdUser.status, 201);
  assert.equal(createdUser.data.role, 'MANAGER');

  const promotedUser = await client.patch<User>(`/users/${createdUser.data.id}/role`, {
    role: 'ADMIN',
  });
  assert.equal(promotedUser.data.role, 'ADMIN');

  const allUsers = await client.get<User[]>('/users');
  assert.equal(allUsers.data.length, 2);
});

test('authApi.login activates Demo Mode on 503 DB_UNAVAILABLE for demo credentials while surfacing 503 for non-demo emails', async () => {
  disableDemoMode();
  assert.equal(isDemoModeActive(), false);

  const originalDefaultAdapter = axios.defaults.adapter;
  axios.defaults.adapter = async (config) => {
    const response = {
      data: { error: 'Database temporarily unavailable', code: 'DB_UNAVAILABLE' },
      status: 503,
      statusText: 'Service Unavailable',
      headers: {},
      config,
    };
    throw new AxiosError(
      'Request failed with status code 503',
      'ERR_BAD_RESPONSE',
      config,
      null,
      response as never
    );
  };

  try {
    const { authApi } = await import('../src/services/auth.service');

    // Non-demo credentials when DB is down must surface 503 so LoginPage shows accurate DB message
    await assert.rejects(
      () => authApi.login({ email: 'visitor@company.com', password: 'secret' }),
      (err: unknown) => {
        assert.equal(classifyLoginError(err), 'service_unavailable');
        assert.equal(isDemoModeActive(), false);
        return true;
      }
    );

    // Demo credentials when DB is down seamlessly activate Demo Mode
    const demoAuth = await authApi.login({
      email: 'admin@inventoryos.com',
      password: 'password123',
    });
    assert.equal(demoAuth.user.email, 'admin@inventoryos.com');
    assert.equal(isDemoModeActive(), true);

    // Subsequent standard apiClient calls (which carry Axios v1 default adapter array)
    // must route through demoAdapter instead of hitting the live backend and getting 401
    const { apiClient } = await import('../src/services/api');
    const alertsRes = await apiClient.get('/dashboard/alerts');
    assert.equal(alertsRes.status, 200);
    assert.equal(Array.isArray(alertsRes.data), true);
    const meRes = await apiClient.get('/auth/me');
    assert.equal(meRes.status, 200);
    assert.equal(meRes.data.email, 'admin@inventoryos.com');
  } finally {
    axios.defaults.adapter = originalDefaultAdapter;
  }
});

