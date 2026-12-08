import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import http from 'node:http';
import jwt from 'jsonwebtoken';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-for-integrations-rbac';
process.env.VERCEL = '1';

import {
  buildInventoryCogsEnvelope,
  buildPoReceivedEnvelope,
  ledgerStreamService,
  signLedgerStreamPayload,
} from '../src/services/ledger-stream.service';

test.beforeEach(() => {
  ledgerStreamService.resetForTests();
});

test('signLedgerStreamPayload computes deterministic HMAC-SHA256 over timestamp.raw_body', () => {
  const timestamp = '1765195000';
  const rawBody = '{"event_type":"po.received"}';
  const secret = 'lgs_test_mini_erp_secret_0123456789';

  const expected = createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex');
  const actual = signLedgerStreamPayload(timestamp, rawBody, secret);

  assert.equal(actual, expected);
  assert.throws(() => signLedgerStreamPayload(timestamp, rawBody, '   '), /signing secret/i);
});

test('buildPoReceivedEnvelope enforces integer IDR totals with subtotal + tax_ppn === total', () => {
  const env = buildPoReceivedEnvelope({
    tenantId: '01JEXTENANT000000000000001',
    poId: 'po-seed-001',
    receiptBatchRef: 'batch-1',
    supplierName: 'TechVault Distributors',
    idrMultiplier: 16000,
    ppnRate: 0.11,
    occurredAt: '2026-12-08T14:00:00Z',
    eventId: '01JEXERPEVT000000000000001',
    lines: [
      { sku: 'ELEC-SSD-001', name: '2TB NVMe SSD', qty: 5, unitCost: 145 },
      { sku: 'ELEC-RAM-001', name: 'DDR5 32GB Module', qty: 2, unitCost: 118 },
    ],
  });

  // (5 * 145 * 16000) + (2 * 118 * 16000) = 11,600,000 + 3,776,000 = 15,376,000
  assert.equal(env.event_type, 'po.received');
  assert.equal(env.source_app, 'mini-erp');
  assert.equal(env.idempotency_key, 'erp:po:po-seed-001:rcv:batch-1');
  assert.equal(env.payload.currency, 'IDR');
  assert.equal(env.payload.subtotal, 15376000);
  assert.equal(env.payload.tax_ppn, 1691360);
  assert.equal(env.payload.total, 17067360);
  assert.equal(env.payload.subtotal + env.payload.tax_ppn, env.payload.total);
  assert.equal(env.payload.lines.length, 2);
});

test('buildInventoryCogsEnvelope builds balanced integer IDR inventory.cogs_posted envelope', () => {
  const env = buildInventoryCogsEnvelope({
    tenantId: '01JEXTENANT000000000000001',
    movementId: 'mov-901',
    movementType: 'issue',
    sku: 'PRPH-KBD-001',
    productName: 'Mechanical Keyboard TKL',
    qty: 3,
    unitCost: 80,
    idrMultiplier: 16000,
    occurredAt: '2026-12-08T14:05:00Z',
    eventId: '01JEXERPEVT000000000000002',
  });

  // 3 * 80 * 16000 = 3,840,000
  assert.equal(env.event_type, 'inventory.cogs_posted');
  assert.equal(env.source_app, 'mini-erp');
  assert.equal(env.idempotency_key, 'erp:movement:mov-901');
  assert.equal(env.payload.subtotal, 3840000);
  assert.equal(env.payload.tax_ppn, 0);
  assert.equal(env.payload.total, 3840000);
  assert.equal(env.payload.cogs_total, 3840000);
});

test('ledgerStreamService dispatches signed headers, masks secrets, queues offline failures, and retries cleanly', async () => {
  const receivedRequests: Array<{ headers: http.IncomingHttpHeaders; body: string }> = [];
  let failNext = true;

  const mockLedger = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += String(chunk);
    });
    req.on('end', () => {
      if (req.url === '/api/v1/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'ok', service: 'legacya-ledger' }));
        return;
      }
      receivedRequests.push({ headers: req.headers, body: raw });
      if (failNext) {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ message: 'Ledger temporarily busy' }));
        return;
      }
      res.writeHead(201, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          status: 'processed',
          inbox_id: '01JINBOXERP1',
          journal_entry_id: '01JJOURNALERP1',
        })
      );
    });
  });

  await new Promise<void>((resolve) => mockLedger.listen(0, '127.0.0.1', resolve));
  const addr = mockLedger.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const publicCfg = ledgerStreamService.updateConfig({
      enabled: true,
      ledgerUrl: baseUrl,
      tenantId: '01JEXTENANT000000000000001',
      signingSecret: 'lgs_erp_secret_abcdef1234567890',
      idrMultiplier: 16000,
      ppnRate: 0.11,
    });

    assert.equal(publicCfg.hasSecret, true);
    assert.equal(publicCfg.secretHint, 'lgs_erp...7890');
    assert.equal('signingSecret' in publicCfg, false);

    const health = await ledgerStreamService.pingHealth();
    assert.equal(health.ok, true);

    const failedRecord = await ledgerStreamService.emitInventoryCogsPosted({
      movementId: 'mov-test-1',
      movementType: 'issue',
      sku: 'ELEC-SSD-001',
      productName: '2TB NVMe SSD',
      qty: 2,
      unitCost: 150,
    });

    assert.equal(failedRecord?.status, 'failed');
    assert.equal(ledgerStreamService.getOutbox().length, 1);

    failNext = false;
    await ledgerStreamService.retryAllPending();

    const retried = ledgerStreamService.getOutbox()[0];
    assert.equal(retried.status, 'processed');
    assert.equal(retried.journalEntryId, '01JJOURNALERP1');
    assert.equal(receivedRequests.length, 2);

    const lastReq = receivedRequests[1];
    assert.equal(lastReq.headers['x-legacya-source'], 'mini-erp');
    const ts = String(lastReq.headers['x-legacya-timestamp']);
    const sig = String(lastReq.headers['x-legacya-signature']);
    assert.equal(sig, signLedgerStreamPayload(ts, lastReq.body, 'lgs_erp_secret_abcdef1234567890'));
  } finally {
    await new Promise<void>((resolve) => mockLedger.close(() => resolve()));
  }
});

test('integrations API enforces JWT auth and ADMIN RBAC on config mutations', async () => {
  process.env.VERCEL = '1';
  process.env.JWT_SECRET = 'test-jwt-secret-for-integrations-rbac';
  const { default: app } = await import('../src/server');

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;

  const secret = process.env.JWT_SECRET!;
  const staffToken = jwt.sign(
    {
      sub: 'usr-staff-1',
      email: 'staff@inventoryos.com',
      role: 'STAFF',
    },
    secret
  );
  const adminToken = jwt.sign(
    {
      sub: 'usr-admin-1',
      email: 'admin@inventoryos.com',
      role: 'ADMIN',
    },
    secret
  );

  try {
    const unauthRes = await fetch(`http://127.0.0.1:${port}/api/integrations/ledger-stream`);
    assert.equal(unauthRes.status, 401);

    const staffGetRes = await fetch(`http://127.0.0.1:${port}/api/integrations/ledger-stream`, {
      headers: { Authorization: `Bearer ${staffToken}` },
    });
    assert.equal(staffGetRes.status, 200);

    const staffPutRes = await fetch(
      `http://127.0.0.1:${port}/api/integrations/ledger-stream/config`,
      {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${staffToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ enabled: true, tenantId: '01JEX...' }),
      }
    );
    assert.equal(staffPutRes.status, 403);

    const adminPutRes = await fetch(
      `http://127.0.0.1:${port}/api/integrations/ledger-stream/config`,
      {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          enabled: true,
          ledgerUrl: 'http://127.0.0.1:8000',
          tenantId: '01JEXTENANT000000000000001',
          signingSecret: 'lgs_admin_rotated_secret_9999',
          idrMultiplier: 16000,
          ppnRate: 0.11,
        }),
      }
    );
    assert.equal(adminPutRes.status, 200);
    const adminBody = (await adminPutRes.json()) as {
      config: { enabled: boolean; hasSecret: boolean; secretHint: string };
    };
    assert.equal(adminBody.config.enabled, true);
    assert.equal(adminBody.config.hasSecret, true);
    assert.equal(adminBody.config.secretHint, 'lgs_adm...9999');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
