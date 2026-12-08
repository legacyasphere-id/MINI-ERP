import { Router, type RequestHandler } from 'express';
import { authorize } from '../middleware/auth.middleware';
import {
  clearDeliveredLedgerOutbox,
  getLedgerStreamState,
  pingLedgerStreamHealth,
  retryLedgerOutbox,
  triggerTestLedgerEvent,
  updateLedgerStreamConfig,
} from '../controllers/integrations.controller';

export const integrationsRouter = Router();

integrationsRouter.get('/ledger-stream', getLedgerStreamState);
integrationsRouter.put(
  '/ledger-stream/config',
  authorize('ADMIN') as RequestHandler,
  updateLedgerStreamConfig
);
integrationsRouter.post(
  '/ledger-stream/ping',
  authorize('ADMIN', 'MANAGER') as RequestHandler,
  pingLedgerStreamHealth
);
integrationsRouter.post(
  '/ledger-stream/test',
  authorize('ADMIN', 'MANAGER') as RequestHandler,
  triggerTestLedgerEvent
);
integrationsRouter.post(
  '/ledger-stream/retry',
  authorize('ADMIN', 'MANAGER') as RequestHandler,
  retryLedgerOutbox
);
integrationsRouter.delete(
  '/ledger-stream/delivered',
  authorize('ADMIN', 'MANAGER') as RequestHandler,
  clearDeliveredLedgerOutbox
);
