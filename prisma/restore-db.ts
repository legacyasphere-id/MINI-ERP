/**
 * Idempotent database restore & bootstrap script for InventoryOS (MINI-ERP).
 * Verifies PostgreSQL connectivity, applies pending Prisma migrations, seeds
 * baseline SKUs, Purchase Orders, Suppliers, and Demo Admin, and backfills
 * 30-day stock movement history if stock_movements is empty.
 */
import 'dotenv/config';
import path from 'node:path';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { config } from 'dotenv';
import { PrismaClient } from '@prisma/client';

config({ path: path.resolve(__dirname, '../backend/.env') });

async function restoreDatabase(): Promise<void> {
  const dbUrl = process.env.DATABASE_URL?.trim();
  if (!dbUrl) {
    console.error('[db:restore] DATABASE_URL is not configured. Copy .env.example to .env and set a valid PostgreSQL connection string.');
    process.exit(1);
  }

  const rootDir = path.resolve(__dirname, '..');
  const prismaBin = path.resolve(
    rootDir,
    process.platform === 'win32' ? 'node_modules/.bin/prisma.cmd' : 'node_modules/.bin/prisma'
  );
  const tsxBin = path.resolve(
    rootDir,
    process.platform === 'win32' ? 'node_modules/.bin/tsx.cmd' : 'node_modules/.bin/tsx'
  );

  const client = new PrismaClient();
  try {
    console.log('[db:restore] Verifying PostgreSQL connectivity...');
    await client.$queryRaw`SELECT 1`;
    console.log('[db:restore] PostgreSQL connection verified.');

    console.log('[db:restore] Applying Prisma migrations (migrate deploy)...');
    execFileSync(prismaBin, ['migrate', 'deploy', '--schema', path.resolve(__dirname, 'schema.prisma')], {
      cwd: rootDir,
      stdio: 'inherit',
      shell: process.platform === 'win32',
    });

    console.log('[db:restore] Running idempotent catalog, PO, supplier, and admin seed...');
    execFileSync(tsxBin, [path.resolve(__dirname, 'seed.ts')], {
      cwd: rootDir,
      stdio: 'inherit',
      shell: process.platform === 'win32',
    });

    const movementCount = await client.stockMovement.count();
    const movementsSqlPath = path.resolve(__dirname, 'seed-movements.sql');
    if (movementCount === 0 && fs.existsSync(movementsSqlPath)) {
      console.log('[db:restore] Backfilling 30-day stock movement history...');
      const sql = fs.readFileSync(movementsSqlPath, 'utf8');
      await client.$executeRawUnsafe(sql);
    }

    const [products, orders, movements] = await Promise.all([
      client.product.count(),
      client.purchaseOrder.count(),
      client.stockMovement.count(),
    ]);
    console.log(
      `[db:restore] Restore complete: ${products} products, ${orders} purchase orders, ${movements} movements.`
    );
  } finally {
    await client.$disconnect();
  }
}

restoreDatabase().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`[db:restore] Failed to restore database: ${message}`);
  process.exit(1);
});
