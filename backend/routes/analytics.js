import { Router } from 'express';
import { z } from 'zod';
import { authenticate, requireMembership } from '../middleware/access.js';
import { organizationAnalytics } from '../services/analytics.js';
import { send } from '../utils/http.js';

const query = z.strictObject({ days: z.enum(['7', '30', '90', '365']).default('30') });
export function analyticsRoutes(config) {
  const router = Router({ mergeParams: true });
  router.use(authenticate(config), requireMembership);
  router.get('/', async (req, res) => {
    const { days } = query.parse(req.query);
    res.set('Cache-Control', 'no-store');
    send(res, await organizationAnalytics(req.membership.organizationId, Number(days)));
  });
  return router;
}
