import { Membership } from '../models/accounts.js';
import { validateAccessToken } from '../services/sessions.js';
import { id } from '../validators/accounts.js';
import { fail } from '../utils/http.js';

export function authenticate(config) {
  return async (req, res, next) => {
    const authorization = req.get('authorization') ?? '';
    const token = /^Bearer ([A-Za-z0-9._-]+)$/i.exec(authorization)?.[1];
    const session = await validateAccessToken(config, token);
    if (!session) fail(401, 'UNAUTHENTICATED', 'Sign in to continue.');
    req.user = session.user;
    req.sessionFamilyId = session.familyId;
    next();
  };
}

export async function requireMembership(req, res, next) {
  const organizationId = id.parse(req.params.organizationId);
  const membership = await Membership.findOne({ organizationId, userId: req.user.id });
  if (!membership) fail(404, 'ORGANIZATION_NOT_FOUND', 'Organization not found.');
  req.membership = membership;
  next();
}

export function requireRole(...roles) {
  return (req, res, next) => {
    if (!roles.includes(req.membership.role)) fail(403, 'FORBIDDEN', 'Your role cannot perform this action.');
    next();
  };
}
