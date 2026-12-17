import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { authenticate } from '../middleware/access.js';
import { googleLoginState } from '../services/google-oauth.js';
import { linkGoogleAccount, sessions } from '../services/sessions.js';
import { body, fail, HttpError, send } from '../utils/http.js';

export function googleRoutes(config, provider) {
  const router = Router();
  const session = sessions(config);
  const state = googleLoginState(config);
  const limiter = rateLimit({
    windowMs: 900000, limit: 30, standardHeaders: 'draft-8', legacyHeaders: false,
    handler: (_req, _res, next) => next(new HttpError(429, 'GOOGLE_LIMIT', 'Too many sign-in attempts. Try again later.')),
  });
  const startSchema = z.strictObject({ returnTo: z.string().max(512).optional() });
  function origin(req, _res, next) {
    if (req.get('origin') !== config.APP_ORIGIN) fail(403, 'INVALID_ORIGIN', 'Request origin is not allowed.');
    if (!provider) fail(503, 'GOOGLE_UNAVAILABLE', 'Google sign-in is not configured.');
    next();
  }
  router.post('/start', limiter, origin, body(startSchema), (req, res) => {
    send(res, { url: provider.authorizationUrl(state.start(res, req.input.returnTo)) });
  });
  router.post('/link', limiter, origin, authenticate(config), (req, res) => {
    send(res, { url: provider.authorizationUrl(state.start(res, '/app/profile', {
      userId: req.user.id, familyId: req.sessionFamilyId,
    })) });
  });
  router.get('/callback', limiter, async (req, res) => {
    const flow = state.finish(req, res);
    const errorPage = flow?.link ? '/app/profile' : '/login';
    const sendError = code => {
      const params = new URLSearchParams({ google: code });
      const fragment = !flow?.link && flow?.returnTo && flow.returnTo !== '/app'
        ? '#' + new URLSearchParams({ returnTo: flow.returnTo }) : '';
      return res.redirect(303, config.APP_ORIGIN + errorPage + '?' + params + fragment);
    };
    if (!flow || !provider) return sendError('invalid');
    const code = req.query.code;
    if (typeof code !== 'string' || !code || code.length > 2048) return sendError('cancelled');
    try {
      const identity = await provider.exchange(code, flow);
      if (flow.link) {
        await linkGoogleAccount(flow.link, identity);
        return res.redirect(303, config.APP_ORIGIN + '/app/profile?google=linked');
      }
      await session.googleSignIn(identity, res);
      return res.redirect(303, config.APP_ORIGIN + flow.returnTo);
    } catch (error) {
      const redirects = { GOOGLE_LINK_REQUIRED: 'link_required', GOOGLE_IDENTITY: 'identity',
        GOOGLE_LINK_EMAIL: 'email_mismatch', GOOGLE_LINK_USED: 'already_linked', GOOGLE_LINK_SESSION: 'expired' };
      return sendError(redirects[error.code] ?? 'unavailable');
    }
  });
  return router;
}
