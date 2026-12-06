import { Request, Response } from 'express';
import { prisma } from '../services/prisma.service';

export type DbPingFn = () => Promise<unknown>;

const defaultPing: DbPingFn = () => prisma.$queryRaw`SELECT 1`;

export function createHealthHandler(ping: DbPingFn = defaultPing, timeoutMs = 2500) {
  return async (_req: Request, res: Response): Promise<void> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeoutPromise = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('Database health check timed out')), timeoutMs);
      });
      await Promise.race([ping(), timeoutPromise]);
      res.status(200).json({ status: 'ok', db: 'connected' });
    } catch {
      res.status(503).json({ status: 'degraded', db: 'unreachable' });
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
}

export const getApiHealth = createHealthHandler();
