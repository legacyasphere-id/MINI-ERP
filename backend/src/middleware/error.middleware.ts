import { Request, Response, NextFunction } from 'express';

export interface AppError extends Error {
  statusCode?: number;
  code?: string;
  errorCode?: string;
}

const DB_ERROR_CODES = new Set([
  'P1000',
  'P1001',
  'P1002',
  'P1003',
  'P1008',
  'P1017',
]);

const DB_ERROR_PATTERNS = [
  "can't reach database server",
  'cannot reach database server',
  'environment variable not found: database_url',
  'timed out fetching a new connection',
  'server has closed the connection',
  'error initializing datasource',
  'connection terminated unexpectedly',
];

export function isDatabaseUnavailableError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;

  const candidate = err as AppError;
  if (typeof candidate.statusCode === 'number' && candidate.statusCode >= 400 && candidate.statusCode < 500) {
    return false;
  }

  if (
    candidate.name === 'PrismaClientInitializationError' ||
    candidate.name === 'PrismaClientRustPanicError'
  ) {
    return true;
  }

  if (
    (typeof candidate.code === 'string' && DB_ERROR_CODES.has(candidate.code)) ||
    (typeof candidate.errorCode === 'string' && DB_ERROR_CODES.has(candidate.errorCode))
  ) {
    return true;
  }

  const msg = typeof candidate.message === 'string' ? candidate.message.toLowerCase() : '';
  return DB_ERROR_PATTERNS.some((pattern) => msg.includes(pattern));
}

export const errorHandler = (
  err: AppError,
  _req: Request,
  res: Response,
  _next: NextFunction
): void => {
  if (process.env.NODE_ENV === 'development') {
    console.error('[error]', err);
  }

  if (isDatabaseUnavailableError(err)) {
    res.status(503).json({
      error: 'Database temporarily unavailable',
      code: 'DB_UNAVAILABLE',
    });
    return;
  }

  const statusCode = err.statusCode ?? 500;
  const message = statusCode === 500 ? 'Internal server error' : err.message;

  res.status(statusCode).json({ error: message });
};
