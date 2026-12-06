import test from 'node:test';
import assert from 'node:assert/strict';
import type { Request, Response, NextFunction } from 'express';
import { errorHandler, isDatabaseUnavailableError, type AppError } from '../src/middleware/error.middleware';
import { createHealthHandler } from '../src/controllers/health.controller';

function createMockRes() {
  let statusCode = 200;
  let body: unknown = undefined;
  const res = {
    status(code: number) {
      statusCode = code;
      return this;
    },
    json(payload: unknown) {
      body = payload;
      return this;
    },
  } as unknown as Response;

  return {
    res,
    getStatus: () => statusCode,
    getBody: () => body,
  };
}

test('errorHandler maps PrismaClientInitializationError to 503 DB_UNAVAILABLE', () => {
  const err = new Error("Can't reach database server at `aws-0-ap-southeast-1.pooler.supabase.com:5432`");
  err.name = 'PrismaClientInitializationError';

  assert.equal(isDatabaseUnavailableError(err), true);

  const mock = createMockRes();
  errorHandler(err as AppError, {} as Request, mock.res, (() => {}) as NextFunction);

  assert.equal(mock.getStatus(), 503);
  assert.deepEqual(mock.getBody(), {
    error: 'Database temporarily unavailable',
    code: 'DB_UNAVAILABLE',
  });
});

test('errorHandler maps P1001, P1002, and P1003 error codes to 503 DB_UNAVAILABLE', () => {
  for (const code of ['P1001', 'P1002', 'P1003']) {
    const err = Object.assign(new Error(`Prisma error ${code}`), { code });
    assert.equal(isDatabaseUnavailableError(err), true, `Expected ${code} to be classified as DB unavailable`);

    const mock = createMockRes();
    errorHandler(err as AppError, {} as Request, mock.res, (() => {}) as NextFunction);

    assert.equal(mock.getStatus(), 503);
    assert.deepEqual(mock.getBody(), {
      error: 'Database temporarily unavailable',
      code: 'DB_UNAVAILABLE',
    });
  }
});

test('errorHandler maps missing DATABASE_URL initialization failure to 503 DB_UNAVAILABLE', () => {
  const err = new Error('Environment variable not found: DATABASE_URL.');
  assert.equal(isDatabaseUnavailableError(err), true);

  const mock = createMockRes();
  errorHandler(err as AppError, {} as Request, mock.res, (() => {}) as NextFunction);

  assert.equal(mock.getStatus(), 503);
  assert.deepEqual(mock.getBody(), {
    error: 'Database temporarily unavailable',
    code: 'DB_UNAVAILABLE',
  });
});

test('errorHandler preserves 401 status and message', () => {
  const err: AppError = Object.assign(new Error('Invalid credentials'), { statusCode: 401 });
  assert.equal(isDatabaseUnavailableError(err), false);

  const mock = createMockRes();
  errorHandler(err, {} as Request, mock.res, (() => {}) as NextFunction);

  assert.equal(mock.getStatus(), 401);
  assert.deepEqual(mock.getBody(), { error: 'Invalid credentials' });
});

test('errorHandler preserves generic 500 Internal server error for non-DB bugs', () => {
  const err = new Error('Unexpected null reference in calculation');
  assert.equal(isDatabaseUnavailableError(err), false);

  const mock = createMockRes();
  errorHandler(err as AppError, {} as Request, mock.res, (() => {}) as NextFunction);

  assert.equal(mock.getStatus(), 500);
  assert.deepEqual(mock.getBody(), { error: 'Internal server error' });
});

test('health handler returns 200 { status: "ok", db: "connected" } when SELECT 1 succeeds', async () => {
  const handler = createHealthHandler(async () => [{ '?column?': 1 }], 500);
  const mock = createMockRes();

  await handler({} as Request, mock.res);

  assert.equal(mock.getStatus(), 200);
  assert.deepEqual(mock.getBody(), { status: 'ok', db: 'connected' });
});

test('health handler returns 503 { status: "degraded", db: "unreachable" } when DB throws', async () => {
  const handler = createHealthHandler(async () => {
    throw Object.assign(new Error("Can't reach database server"), { code: 'P1001' });
  }, 500);
  const mock = createMockRes();

  await handler({} as Request, mock.res);

  assert.equal(mock.getStatus(), 503);
  assert.deepEqual(mock.getBody(), { status: 'degraded', db: 'unreachable' });
});

test('health handler returns 503 { status: "degraded", db: "unreachable" } when DB ping times out', async () => {
  const handler = createHealthHandler(
    () => new Promise((resolve) => setTimeout(resolve, 300)),
    40
  );
  const mock = createMockRes();

  await handler({} as Request, mock.res);

  assert.equal(mock.getStatus(), 503);
  assert.deepEqual(mock.getBody(), { status: 'degraded', db: 'unreachable' });
});

test('apiRouter mounts GET /api/health publicly before JWT auth middleware', async () => {
  process.env.VERCEL = '1';
  const { default: app } = await import('../src/server');
  const http = await import('node:http');

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;

  try {
    const rootRes = await fetch(`http://127.0.0.1:${port}/health`);
    assert.equal(rootRes.status, 200);
    const rootBody = (await rootRes.json()) as { status: string };
    assert.equal(rootBody.status, 'ok');

    // Without Authorization header, /api/health must NOT return 401
    const apiHealthRes = await fetch(`http://127.0.0.1:${port}/api/health`);
    assert.notEqual(apiHealthRes.status, 401);
    assert.ok(apiHealthRes.status === 200 || apiHealthRes.status === 503);
    const apiHealthBody = (await apiHealthRes.json()) as { status: string; db: string };
    assert.ok(apiHealthBody.db === 'connected' || apiHealthBody.db === 'unreachable');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

