import { createHash, randomBytes, randomUUID } from 'node:crypto';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { User, RefreshToken, PasswordReset } from '../models/accounts.js';
import { fail } from '../utils/http.js';

export const opaqueToken = () => randomBytes(32).toString('hex');
export const digest = (token) => createHash('sha256').update(token).digest('hex');
const dummyHash = '$2b$12$C6UzMDM.H6dfI/f/IKcEe.79g2H29ssn7QH1QfTsPvkZLqfT3i.8y';
export const publicUser = ({ id, email, name, googleSubject }) => ({ id, email, name, googleConnected: Boolean(googleSubject) });

export async function linkGoogleAccount({ userId, familyId }, identity) {
  const active = await RefreshToken.exists({ userId, familyId, revokedAt: null, usedAt: null, expiresAt: { $gt: new Date() } });
  if (!active) fail(401, 'GOOGLE_LINK_SESSION', 'Sign in again to link Google.');
  const user = await User.findById(userId);
  if (user?.email !== identity.email) fail(403, 'GOOGLE_LINK_EMAIL', 'Choose the Google account with your PulseOps email address.');
  if (user.googleSubject && user.googleSubject !== identity.subject) fail(409, 'GOOGLE_LINK_USED', 'A Google account is already linked.');
  try {
    const result = await User.updateOne({ _id: user.id, $or: [
      { googleSubject: null }, { googleSubject: identity.subject },
    ] }, { googleSubject: identity.subject });
    if (!result.matchedCount) fail(409, 'GOOGLE_LINK_USED', 'A Google account is already linked.');
  } catch (error) {
    if (error.code === 11000) fail(409, 'GOOGLE_LINK_USED', 'This Google account is already linked.');
    throw error;
  }
}

export async function validateAccessToken(config, token) {
  if (typeof token !== 'string' || token.length > 2048) return null;
  let claims;
  try {
    claims = jwt.verify(token, config.JWT_ACCESS_SECRET, {
      algorithms: ['HS256'], issuer: 'pulseops', audience: 'pulseops-api',
    });
  } catch {
    return null;
  }
  if (!claims || typeof claims.sub !== 'string' || !/^[a-f0-9]{24}$/i.test(claims.sub) ||
      typeof claims.familyId !== 'string' || !/^[a-f0-9-]{36}$/i.test(claims.familyId) ||
      !Number.isInteger(claims.version) || !Number.isInteger(claims.exp)) return null;
  const user = await User.findById(claims.sub);
  if (!user || user.sessionVersion !== claims.version) return null;
  const active = await RefreshToken.exists({
    userId: user.id, familyId: claims.familyId, usedAt: null, revokedAt: null, expiresAt: { $gt: new Date() },
  });
  return active ? { user, familyId: claims.familyId, expiresAt: claims.exp * 1000 } : null;
}

export function sessions(config) {
  const lifetime = config.REFRESH_TTL_DAYS * 86400000;
  const cookie = { httpOnly: true, secure: config.NODE_ENV === 'production', sameSite: 'strict', path: '/api/v1/auth' };
  const cookieName = 'pulseops_refresh';

  async function issue(user, familyId = randomUUID(), session, expiresAt = new Date(Date.now() + lifetime)) {
    const token = opaqueToken();
    await RefreshToken.create([{ userId: user.id, familyId, digest: digest(token), expiresAt }], { session });
    return { token, expiresAt, accessToken: jwt.sign({ version: user.sessionVersion, familyId }, config.JWT_ACCESS_SECRET, {
      subject: user.id, expiresIn: config.JWT_ACCESS_TTL_SECONDS, algorithm: 'HS256',
      issuer: 'pulseops', audience: 'pulseops-api',
    }) };
  }

  function deliver(res, issued, user) {
    res.cookie(cookieName, issued.token, { ...cookie, expires: issued.expiresAt });
    return { accessToken: issued.accessToken, user: publicUser(user) };
  }

  function read(req) {
    const token = req.cookies[cookieName];
    return typeof token === 'string' && /^[a-f0-9]{64}$/.test(token) ? digest(token) : null;
  }

  return {
    async register(input, res) {
      const passwordHash = await bcrypt.hash(input.password, 12);
      const { user, issued } = await mongoose.connection.transaction(async (session) => {
        const [user] = await User.create([{ email: input.email, name: input.name, passwordHash }], { session });
        return { user, issued: await issue(user, undefined, session) };
      });
      return deliver(res, issued, user);
    },
    async login(input, res) {
      const user = await User.findOne({ email: input.email }).select('+passwordHash');
      const valid = await bcrypt.compare(input.password, user?.passwordHash ?? dummyHash);
      if (!user?.passwordHash || !valid) fail(401, 'INVALID_CREDENTIALS', 'Check your email and password.');
      return deliver(res, await issue(user), user);
    },
    async googleSignIn(identity, res) {
      const { user, issued } = await mongoose.connection.transaction(async session => {
        let user = await User.findOne({ googleSubject: identity.subject }).session(session);
        if (!user) {
          if (await User.exists({ email: identity.email }).session(session)) {
            fail(409, 'GOOGLE_LINK_REQUIRED', 'Sign in with your password and connect Google in Profile.');
          }
          [user] = await User.create([{
            email: identity.email, name: identity.name, googleSubject: identity.subject,
          }], { session });
        }
        return { user, issued: await issue(user, undefined, session) };
      });
      return deliver(res, issued, user);
    },
    async refresh(req, res, events) {
      const key = read(req);
      if (!key) fail(401, 'INVALID_SESSION', 'Sign in to continue.');
      const result = await mongoose.connection.transaction(async (session) => {
        const current = await RefreshToken.findOne({ digest: key, expiresAt: { $gt: new Date() } }).session(session);
        if (!current || current.revokedAt) return null;
        if (current.usedAt) {
          await RefreshToken.updateMany({ familyId: current.familyId }, { revokedAt: new Date() }, { session });
          return { revokedFamilyId: current.familyId };
        }
        const user = await User.findById(current.userId).session(session);
        if (!user) return null;
        current.usedAt = new Date();
        await current.save({ session });
        return { user, issued: await issue(user, current.familyId, session, current.expiresAt) };
      });
      if (result?.revokedFamilyId) events.emit('session:ended', { familyId: result.revokedFamilyId });
      if (!result?.issued) fail(401, 'INVALID_SESSION', 'Sign in to continue.');
      return deliver(res, result.issued, result.user);
    },
    async logout(req, res, events) {
      const key = read(req);
      const familyId = key && await mongoose.connection.transaction(async session => {
        const token = await RefreshToken.findOne({ digest: key }).session(session);
        if (!token) return null;
        await RefreshToken.updateMany({ familyId: token.familyId, revokedAt: null }, { revokedAt: new Date() }, { session });
        return token.familyId;
      });
      if (familyId) events.emit('session:ended', { familyId });
      res.clearCookie(cookieName, cookie);
    },
    async forgot({ email }, mail) {
      const user = await User.findOne({ email });
      if (!user) return;
      const token = opaqueToken();
      await PasswordReset.create({ userId: user.id, digest: digest(token), expiresAt: new Date(Date.now() + 1800000) });
      await mail({ to: email, subject: 'Reset your PulseOps password',
        text: `This link expires in 30 minutes: ${config.APP_ORIGIN}/reset-password#token=${token}` });
    },
    async reset({ token, password }) {
      const passwordHash = await bcrypt.hash(password, 12);
      return mongoose.connection.transaction(async (session) => {
        const reset = await PasswordReset.findOneAndUpdate(
          { digest: digest(token), usedAt: null, expiresAt: { $gt: new Date() } },
          { usedAt: new Date() }, { session },
        );
        if (!reset) fail(400, 'INVALID_RESET', 'This password reset link is invalid or expired.');
        await User.updateOne({ _id: reset.userId }, { passwordHash, $inc: { sessionVersion: 1 } }, { session });
        await RefreshToken.updateMany({ userId: reset.userId }, { revokedAt: new Date() }, { session });
        await PasswordReset.deleteMany({ userId: reset.userId }, { session });
        return String(reset.userId);
      });
    },
  };
}
