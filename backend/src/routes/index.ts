import { Router, type RequestHandler } from 'express';
import { authRouter }      from './auth.routes';
import { productsRouter }  from './products.routes';
import { usersRouter }     from './users.routes';
import { movementsRouter } from './movements.routes';
import { dashboardRouter } from './dashboard.routes';
import { ordersRouter }     from './orders.routes';
import { suppliersRouter }  from './suppliers.routes';
import { analyticsRouter }  from './analytics.routes';
import { settingsRouter }   from './settings.routes';
import { integrationsRouter } from './integrations.routes';
import { getApiHealth }     from '../controllers/health.controller';
import { authenticate }     from '../middleware/auth.middleware';

export const router = Router();

// Public - no token required
router.get('/health', getApiHealth);
router.use('/auth', authRouter);

// Protected - valid JWT required for everything below
router.use(authenticate as RequestHandler);
router.use('/products',  productsRouter);
router.use('/users',     usersRouter);
router.use('/movements', movementsRouter);
router.use('/dashboard', dashboardRouter);
router.use('/orders',    ordersRouter);
router.use('/suppliers', suppliersRouter);
router.use('/analytics', analyticsRouter);
router.use('/settings',  settingsRouter);
router.use('/integrations', integrationsRouter);
