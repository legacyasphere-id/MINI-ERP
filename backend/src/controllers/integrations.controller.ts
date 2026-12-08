import { Request, Response, NextFunction } from 'express';
import { z, ZodError } from 'zod';
import {
  ledgerStreamService,
  type ErpLedgerEventType,
} from '../services/ledger-stream.service';

const UpdateConfigSchema = z.object({
  enabled: z.boolean().optional(),
  ledgerUrl: z.string().url().optional(),
  tenantId: z.string().max(64).optional(),
  signingSecret: z.string().max(256).optional(),
  idrMultiplier: z.number().int().min(1).max(100000).optional(),
  ppnRate: z.number().min(0).max(1).optional(),
});

const TestEventSchema = z.object({
  eventType: z.enum(['po.received', 'inventory.cogs_posted']).default('po.received'),
});

const RetrySchema = z.object({
  id: z.string().min(1).optional(),
});

export const getLedgerStreamState = (_req: Request, res: Response): void => {
  res.json({
    config: ledgerStreamService.getPublicConfig(),
    outbox: ledgerStreamService.getOutbox(),
  });
};

export const updateLedgerStreamConfig = (req: Request, res: Response, next: NextFunction): void => {
  try {
    const parsed = UpdateConfigSchema.parse(req.body);
    const config = ledgerStreamService.updateConfig(parsed);
    res.json({
      config,
      outbox: ledgerStreamService.getOutbox(),
    });
  } catch (err) {
    if (err instanceof ZodError) {
      res.status(400).json({ error: 'Validation failed', issues: err.issues });
      return;
    }
    next(err);
  }
};

export const pingLedgerStreamHealth = async (
  _req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const result = await ledgerStreamService.pingHealth();
    res.json(result);
  } catch (err) {
    next(err);
  }
};

export const triggerTestLedgerEvent = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const parsed = TestEventSchema.parse(req.body ?? {});
    const record = await ledgerStreamService.sendTestEvent(parsed.eventType as ErpLedgerEventType);
    res.status(201).json({
      record,
      outbox: ledgerStreamService.getOutbox(),
    });
  } catch (err) {
    if (err instanceof ZodError) {
      res.status(400).json({ error: 'Validation failed', issues: err.issues });
      return;
    }
    next(err);
  }
};

export const retryLedgerOutbox = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const parsed = RetrySchema.parse(req.body ?? {});
    if (parsed.id) {
      const record = await ledgerStreamService.retryRecord(parsed.id);
      if (!record) {
        res.status(404).json({ error: 'Outbox record not found' });
        return;
      }
    } else {
      await ledgerStreamService.retryAllPending();
    }
    res.json({
      outbox: ledgerStreamService.getOutbox(),
    });
  } catch (err) {
    if (err instanceof ZodError) {
      res.status(400).json({ error: 'Validation failed', issues: err.issues });
      return;
    }
    next(err);
  }
};

export const clearDeliveredLedgerOutbox = (_req: Request, res: Response): void => {
  ledgerStreamService.clearDelivered();
  res.json({
    outbox: ledgerStreamService.getOutbox(),
  });
};
