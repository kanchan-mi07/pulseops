import { createHash, createPublicKey, randomBytes, timingSafeEqual } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { email } from '../validators/accounts.js';
import { fail } from '../utils/http.js';

const stateCookie = 'pulseops_google_state';
const audience = 'pulseops-google-oauth';
const issuers = ['https://accounts.google.com', 'accounts.google.com'];
const random = () => randomBytes(32).toString('base64url');
const googleFailure = () => fail(502, 'GOOGLE_UNAVAILABLE', 'Google sign-in is temporarily unavailable.');

export function safeReturnPath(value) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.length > 512) return '/app';
  try {
    const base = 'https://pulseops.invalid';
    const url = new URL(value, base);
    if (url.origin !== base || !/^\/(?:app(?:\/|$)|invite$)/.test(url.pathname)) return '/app';
    return url.pathname + url.search + url.hash;
  } catch {
    return '/app';
  }
}

export function makeGoogleProvider(config, fetcher = fetch) {
  if (!config.GOOGLE_CLIENT_ID || !config.GOOGLE_CLIENT_SECRET) return null;
  const redirectUri = config.APP_ORIGIN + '/api/v1/auth/google/callback';
  let cache;
  async function keyFor(kid) {
    if (!cache || Date.now() >= cache.expiresAt || !cache.keys.some(key => key.kid === kid)) {
      const response = await fetcher('https://www.googleapis.com/oauth2/v3/certs', {
        signal: AbortSignal.timeout(5000), redirect: 'error',
      });
      if (!response.ok) googleFailure();
      const data = await response.json();
      if (!Array.isArray(data.keys)) googleFailure();
      cache = { keys: data.keys, expiresAt: Date.now() + 3600000 };
    }
    const key = cache.keys.find(item => item.kid === kid && item.kty === 'RSA');
    if (!key) googleFailure();
    return createPublicKey({ key, format: 'jwk' });
  }

  return {
    authorizationUrl({ state, nonce, verifier }) {
      const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
      url.search = new URLSearchParams({
        client_id: config.GOOGLE_CLIENT_ID, redirect_uri: redirectUri, response_type: 'code',
        scope: 'openid email profile', state, nonce, prompt: 'select_account',
        code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
      });
      return url.href;
    },
    async exchange(code, state) {
      let claims;
      try {
        const response = await fetcher('https://oauth2.googleapis.com/token', {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
          body: new URLSearchParams({
            code, code_verifier: state.verifier, client_id: config.GOOGLE_CLIENT_ID,
            client_secret: config.GOOGLE_CLIENT_SECRET, redirect_uri: redirectUri, grant_type: 'authorization_code',
          }),
        });
        if (!response.ok) googleFailure();
        const { id_token: token } = await response.json();
        const decoded = typeof token === 'string' && token.length <= 12000 && jwt.decode(token, { complete: true });
        if (decoded?.header?.alg !== 'RS256' || typeof decoded.header.kid !== 'string') googleFailure();
        claims = jwt.verify(token, await keyFor(decoded.header.kid), {
          algorithms: ['RS256'], audience: config.GOOGLE_CLIENT_ID, issuer: issuers, clockTolerance: 10,
        });
      } catch {
        googleFailure();
      }
      const address = email.safeParse(claims.email);
      if (claims.nonce !== state.nonce || !Number.isInteger(claims.exp) ||
          (claims.azp && claims.azp !== config.GOOGLE_CLIENT_ID) ||
          typeof claims.sub !== 'string' || !claims.sub || claims.sub.length > 255 ||
          !address.success || claims.email_verified !== true ||
          (!address.data.endsWith('@gmail.com') && !claims.hd)) {
        fail(403, 'GOOGLE_IDENTITY', 'Use a verified Gmail or Google Workspace address.');
      }
      return { subject: claims.sub, email: address.data, name: String(claims.name ?? '').trim().slice(0, 80) || 'PulseOps member' };
    },
  };
}

export function googleLoginState(config) {
  const options = { httpOnly: true, sameSite: 'lax', secure: config.NODE_ENV === 'production', path: '/api/v1/auth/google' };
  return {
    start(res, returnTo, link) {
      const flow = { state: random(), nonce: random(), verifier: random(), returnTo: safeReturnPath(returnTo), link };
      const token = jwt.sign(flow, config.JWT_ACCESS_SECRET, { algorithm: 'HS256', audience, expiresIn: '10m' });
      res.cookie(stateCookie, token, { ...options, maxAge: 600000 });
      return flow;
    },
    finish(req, res) {
      res.clearCookie(stateCookie, options);
      try {
        const flow = jwt.verify(req.cookies[stateCookie], config.JWT_ACCESS_SECRET, { algorithms: ['HS256'], audience });
        const state = req.query.state;
        if (typeof state !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(state) ||
            !timingSafeEqual(Buffer.from(state), Buffer.from(flow.state))) return null;
        return flow;
      } catch {
        return null;
      }
    },
  };
}
