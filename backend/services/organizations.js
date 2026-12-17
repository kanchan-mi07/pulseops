import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { Invitation, Membership, Organization } from '../models/accounts.js';
import { digest, opaqueToken } from './sessions.js';
import { fail } from '../utils/http.js';

export async function createOrganization(userId, name) {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'org';
  return mongoose.connection.transaction(async (session) => {
    const [org] = await Organization.create([{ name, slug: `${base}-${randomUUID().slice(0, 8)}` }], { session });
    await Membership.create([{ organizationId: org.id, userId, role: 'Owner' }], { session });
    return { id: org.id, name: org.name, slug: org.slug, role: 'Owner' };
  });
}

export async function listOrganizations(userId) {
  const rows = await Membership.find({ userId }).populate('organizationId', 'name slug');
  return rows.filter(row => row.organizationId).map(({ organizationId, role }) => ({
    id: organizationId.id, name: organizationId.name, slug: organizationId.slug, role,
  }));
}

export function canManage(actor, target) {
  if (target === 'Owner' || !['Owner', 'Admin'].includes(actor) || (actor === 'Admin' && target === 'Admin')) {
    fail(403, 'FORBIDDEN', 'Your role cannot manage that membership.');
  }
}

export async function transferOwnership(actor, membershipId) {
  const organizationId = actor.organizationId;
  await mongoose.connection.transaction(async session => {
    const recipient = await Membership.findOne({ _id: membershipId, organizationId, role: 'Admin' }).session(session);
    if (!recipient) fail(404, 'ADMIN_NOT_FOUND', 'Select an Admin in this organization.');
    const previous = await Membership.updateOne(
      { _id: actor.id, organizationId, role: 'Owner' }, { role: 'Admin' }, { session },
    );
    if (!previous.matchedCount) fail(409, 'OWNER_CHANGED', 'Ownership has changed. Reload and try again.');
    recipient.role = 'Owner';
    await recipient.save({ session });
  });
}

export async function invite(actor, input, mail, origin) {
  canManage(actor.role, input.role);
  if (!mail) fail(503, 'EMAIL_UNAVAILABLE', 'Invitation email is unavailable. Configure SMTP.');
  const organizationId = actor.organizationId;
  const members = await Membership.find({ organizationId }).populate('userId', 'email');
  if (members.some(row => row.userId?.email === input.email)) fail(409, 'ALREADY_MEMBER', 'That email already belongs to a member.');
  const token = opaqueToken();
  const key = digest(token);
  await Invitation.findOneAndUpdate({ organizationId, email: input.email }, {
    ...input, createdBy: actor.userId, digest: key, expiresAt: new Date(Date.now() + 7 * 86400000),
  }, { upsert: true, runValidators: true });
  try {
    await mail({ to: input.email, subject: 'Join your team on PulseOps',
      text: `Sign in or register with this email, then open this link within seven days: ${origin}/invite#token=${token}` });
  } catch {
    await Invitation.deleteOne({ digest: key });
    fail(503, 'EMAIL_UNAVAILABLE', 'The invitation email could not be sent. Try again.');
  }
}

export async function acceptInvitation(user, token) {
  return mongoose.connection.transaction(async (session) => {
    const invitation = await Invitation.findOneAndDelete({
      digest: digest(token), email: user.email, expiresAt: { $gt: new Date() },
    }, { session });
    if (!invitation) fail(400, 'INVALID_INVITATION', 'This invitation is invalid, expired, or belongs to another email.');
    const { organizationId, role } = invitation;
    await Membership.updateOne({ organizationId, userId: user.id }, {
      $setOnInsert: { role },
    }, { upsert: true, session, runValidators: true });
    return { organizationId: String(organizationId) };
  });
}
