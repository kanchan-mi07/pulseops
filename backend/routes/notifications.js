import { Router } from 'express';
import { z } from 'zod';
import { authenticate, requireMembership } from '../middleware/access.js';
import { Notification } from '../models/notifications.js';
import { pageOf } from '../services/incidents.js';
import { fail, send } from '../utils/http.js';
import { id } from '../validators/accounts.js';
import { paging } from '../validators/incidents.js';

const optionsSchema = z.strictObject({ ...paging, unread: z.enum(['true', 'false']).optional() });
const fields = 'type title incidentId createdAt readAt';
const filterFor = req => ({ organizationId: req.membership.organizationId, recipientId: req.user.id });

export function notificationRoutes(config) {
  const router = Router({ mergeParams: true });
  router.use(authenticate(config), requireMembership, (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  router.get('/', async (req, res) => {
    const options = optionsSchema.parse(req.query);
    const filter = filterFor(req);
    const [page, unreadCount] = await Promise.all([
      pageOf(Notification, { ...filter, ...(options.unread === 'true' && { readAt: null }) }, options, fields),
      Notification.countDocuments({ ...filter, readAt: null }),
    ]);
    send(res, { ...page, unreadCount });
  });
  router.get('/unread-count', async (req, res) => {
    send(res, { unreadCount: await Notification.countDocuments({ ...filterFor(req), readAt: null }) });
  });
  router.patch('/read-all', async (req, res) => {
    const { modifiedCount } = await Notification.updateMany({ ...filterFor(req), readAt: null }, { readAt: new Date() });
    send(res, { updated: modifiedCount });
  });
  router.patch('/:notificationId/read', async (req, res) => {
    const filter = { ...filterFor(req), _id: id.parse(req.params.notificationId) };
    const notification = await Notification.findOneAndUpdate({ ...filter, readAt: null }, { readAt: new Date() },
      { returnDocument: 'after' });
    const result = notification ?? await Notification.findOne(filter);
    if (!result) fail(404, 'NOTIFICATION_NOT_FOUND', 'Notification not found.');
    send(res, { id: result.id, readAt: result.readAt });
  });
  return router;
}
