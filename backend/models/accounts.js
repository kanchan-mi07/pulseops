import mongoose from 'mongoose';

const { Schema, model } = mongoose;
const ref = (name) => ({ type: Schema.Types.ObjectId, ref: name, required: true });
export const roles = ['Owner', 'Admin', 'Developer', 'Viewer'];

export const User = model('User', new Schema({
  email: { type: String, unique: true, required: true },
  name: { type: String, required: true },
  passwordHash: { type: String, select: false, required() { return !this.googleSubject; } },
  googleSubject: { type: String, unique: true, sparse: true },
  sessionVersion: { type: Number, default: 0 },
}, { timestamps: true }));

export const Organization = model('Organization', new Schema({
  name: { type: String, required: true },
  slug: { type: String, unique: true, required: true },
}, { timestamps: true }));

const membership = new Schema({
  organizationId: ref('Organization'),
  userId: ref('User'),
  role: { type: String, enum: roles, required: true },
}, { timestamps: true });
membership.index({ organizationId: 1, userId: 1 }, { unique: true });
membership.index({ userId: 1, organizationId: 1 });
membership.index({ organizationId: 1 }, { unique: true, partialFilterExpression: { role: 'Owner' } });
export const Membership = model('OrganizationMembership', membership);

const expiry = { type: Date, required: true, expires: 0 };
const digest = { type: String, required: true, unique: true };
const refresh = new Schema({
  userId: ref('User'), familyId: { type: String, index: true },
  digest, expiresAt: expiry, usedAt: Date, revokedAt: Date,
}, { timestamps: true });
refresh.index({ userId: 1, familyId: 1, usedAt: 1, revokedAt: 1, expiresAt: 1 });
export const RefreshToken = model('RefreshToken', refresh);

export const PasswordReset = model('PasswordResetToken', new Schema({
  userId: ref('User'), digest, expiresAt: expiry, usedAt: Date,
}, { timestamps: true }));

const invitation = new Schema({
  organizationId: ref('Organization'), createdBy: ref('User'),
  email: { type: String, required: true },
  role: { type: String, enum: roles.slice(1), required: true },
  digest, expiresAt: expiry,
}, { timestamps: true });
invitation.index({ organizationId: 1, email: 1 }, { unique: true });
export const Invitation = model('Invitation', invitation);
