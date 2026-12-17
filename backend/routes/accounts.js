import { Router } from 'express';
import { z } from 'zod';
import { rateLimit } from 'express-rate-limit';
import { authenticate, requireMembership, requireRole } from '../middleware/access.js';
import { Membership, Organization } from '../models/accounts.js';
import { publicUser, sessions } from '../services/sessions.js';
import { acceptInvitation, canManage, createOrganization, invite, listOrganizations, transferOwnership } from '../services/organizations.js';
import { body, fail, HttpError, send } from '../utils/http.js';
import * as schema from '../validators/accounts.js';

export function accountRoutes(config, mail, events, googleAvailable) {
  const router = Router();
  const service = sessions(config);
  const auth = authenticate(config);
  const slowDown = rateLimit({
    windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: 'draft-8', legacyHeaders: false,
    handler: (_req, _res, next) => next(new HttpError(429, 'RATE_LIMITED', 'Too many requests. Try again later.')),
  });
  const origin = (req, res, next) => {
    if (req.get('origin') !== config.APP_ORIGIN) fail(403, 'INVALID_ORIGIN', 'Request origin is not allowed.');
    next();
  };

  router.use('/auth', (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  router.get('/auth/options', (_req, res) => send(res, { google: googleAvailable, passwordRecovery: Boolean(mail) }));
  router.post('/auth/register', slowDown, origin, body(schema.register), async (req, res) => {
    send(res, await service.register(req.input, res), 201);
  });
  router.post('/auth/login', slowDown, origin, body(schema.login), async (req, res) => send(res, await service.login(req.input, res)));
  router.post('/auth/refresh', origin, async (req, res) => send(res, await service.refresh(req, res, events)));
  router.post('/auth/logout', origin, async (req, res) => { await service.logout(req, res, events); res.sendStatus(204); });
  router.post('/auth/forgot-password', slowDown, origin, body(z.strictObject({ email: schema.email })), async (req, res) => {
    if (!mail) fail(503, 'EMAIL_UNAVAILABLE', 'Password reset email is unavailable. Configure SMTP.');
    void service.forgot(req.input, mail).catch(() => req.log.error('Password reset delivery failed'));
    send(res, { message: 'If the account exists, a reset link will be sent.' }, 202);
  });
  router.post('/auth/reset-password', slowDown, origin, body(z.strictObject({ token: schema.token, password: schema.password })), async (req, res) => {
    const userId = await service.reset(req.input);
    events.emit('session:ended', { userId });
    res.sendStatus(204);
  });

  router.get('/me', auth, (req, res) => send(res, publicUser(req.user)));
  router.patch('/me', auth, body(schema.profile), async (req, res) => {
    req.user.name = req.input.name;
    await req.user.save();
    send(res, publicUser(req.user));
  });
  router.get('/organizations', auth, async (req, res) => send(res, await listOrganizations(req.user.id)));
  router.post('/organizations', auth, body(schema.organization), async (req, res) => {
    send(res, await createOrganization(req.user.id, req.input.name), 201);
  });
  router.post('/invitations/accept', auth, body(z.strictObject({ token: schema.token })), async (req, res) => {
    send(res, await acceptInvitation(req.user, req.input.token));
  });

  const organization = Router({ mergeParams: true });
  organization.use(auth, requireMembership);
  organization.get('/', async (req, res) => {
    const org = await Organization.findById(req.membership.organizationId);
    if (!org) fail(404, 'ORGANIZATION_NOT_FOUND', 'Organization not found.');
    send(res, { id: org.id, name: org.name, slug: org.slug, role: req.membership.role });
  });
  organization.patch('/', requireRole('Owner', 'Admin'), body(schema.organization), async (req, res) => {
    await Organization.updateOne({ _id: req.membership.organizationId }, req.input);
    res.sendStatus(204);
  });
  organization.get('/members', async (req, res) => {
    const rows = await Membership.find({ organizationId: req.membership.organizationId }).populate('userId', 'email name');
    send(res, rows.filter(row => row.userId).map(row => ({ id: row.id, role: row.role, user: publicUser(row.userId) })));
  });
  organization.post('/invitations', requireRole('Owner', 'Admin'), body(z.strictObject({
    email: schema.email, role: schema.editableRole,
  })), async (req, res) => {
    await invite(req.membership, req.input, mail, config.APP_ORIGIN);
    res.sendStatus(204);
  });
  async function target(req) {
    const row = await Membership.findOne({
      _id: schema.id.parse(req.params.membershipId), organizationId: req.membership.organizationId,
    });
    if (!row) fail(404, 'MEMBER_NOT_FOUND', 'Member not found.');
    canManage(req.membership.role, row.role);
    return row;
  }
  organization.patch('/members/:membershipId', requireRole('Owner', 'Admin'),
    body(z.strictObject({ role: schema.editableRole })), async (req, res) => {
      const row = await target(req);
      canManage(req.membership.role, req.input.role);
      const result = await Membership.updateOne({ _id: row.id, role: row.role }, req.input);
      if (!result.matchedCount) fail(409, 'MEMBER_CHANGED', 'This membership changed. Reload and try again.');
      events.emit('membership:role', { organizationId: String(row.organizationId), userId: String(row.userId), role: req.input.role });
      res.sendStatus(204);
    });
  organization.delete('/members/:membershipId', requireRole('Owner', 'Admin'), async (req, res) => {
    const row = await target(req);
    const result = await Membership.deleteOne({ _id: row.id, role: row.role });
    if (!result.deletedCount) fail(409, 'MEMBER_CHANGED', 'This membership changed. Reload and try again.');
    events.emit('membership:removed', { organizationId: String(row.organizationId), userId: String(row.userId) });
    res.sendStatus(204);
  });
  organization.post('/ownership-transfer', requireRole('Owner'), body(z.strictObject({ membershipId: schema.id })), async (req, res) => {
    await transferOwnership(req.membership, req.input.membershipId);
    res.sendStatus(204);
  });
  router.use('/organizations/:organizationId', organization);
  return router;
}
