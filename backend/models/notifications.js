import mongoose from 'mongoose';

const { Schema, model } = mongoose;
const ref = (name, required = true) => ({ type: Schema.Types.ObjectId, ref: name, required });
export const notificationTypes = ['incident_created', 'incident_critical', 'incident_assigned', 'incident_resolved', 'incident_escalated'];

const outbox = new Schema({
  organizationId: ref('Organization'),
  incidentId: ref('Incident'),
  actorId: ref('User', false),
  recipientId: ref('User', false),
  excludeUserId: ref('User', false),
  type: { type: String, enum: notificationTypes, required: true },
  title: { type: String, required: true },
  escalationKey: String,
  availableAt: { type: Date, required: true },
  queuedAt: Date,
  completedAt: Date,
  failedAt: Date,
  expiresAt: { type: Date, expires: 0 },
}, { timestamps: true });
outbox.index({ completedAt: 1, failedAt: 1, availableAt: 1, queuedAt: 1, _id: 1 });
export const OutboxEvent = model('OutboxEvent', outbox);

const notification = new Schema({
  organizationId: ref('Organization'),
  incidentId: ref('Incident'),
  recipientId: ref('User'),
  eventId: ref('OutboxEvent'),
  type: { type: String, enum: notificationTypes, required: true },
  title: { type: String, required: true },
  readAt: { type: Date, default: null },
  emailStatus: { type: String, enum: ['pending', 'sent', 'disabled', 'skipped'], default: 'pending' },
  emailLeaseId: String,
  emailLeaseUntil: Date,
}, { timestamps: true });
notification.index({ organizationId: 1, recipientId: 1, eventId: 1 }, { unique: true });
notification.index({ organizationId: 1, recipientId: 1, createdAt: -1, _id: -1 });
notification.index({ organizationId: 1, recipientId: 1, readAt: 1, createdAt: -1, _id: -1 });
export const Notification = model('Notification', notification);
