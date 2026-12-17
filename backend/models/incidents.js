import mongoose from 'mongoose';

const { Schema, model } = mongoose;
const ref = (name, required = true) => ({ type: Schema.Types.ObjectId, ref: name, required });
export const severities = ['Critical', 'High', 'Medium', 'Low'];
export const statuses = ['Open', 'Investigating', 'Resolved'];

const attachment = new Schema({
  name: String,
  contentType: String,
  size: Number,
  storageId: { type: String, required: true },
  uploadedBy: ref('User'),
  uploadedAt: { type: Date, required: true },
});

const incident = new Schema({
  organizationId: ref('Organization'),
  title: { type: String, required: true, maxlength: 160 },
  description: { type: String, required: true, maxlength: 12000 },
  severity: { type: String, enum: severities, required: true },
  status: { type: String, enum: statuses, default: 'Open' },
  priority: { type: Number, min: 1, max: 4, required: true },
  assigneeId: { ...ref('User', false), default: null },
  createdBy: { ...ref('User', false), required() { return !this.sourceWebhookId; } },
  sourceWebhookId: ref('Webhook', false),
  tags: { type: [String], default: [] },
  errorLogs: { type: String, maxlength: 32000, default: '' },
  attachments: { type: [attachment], default: [] },
  acknowledgedAt: Date,
  resolvedAt: Date,
  deletedAt: { type: Date, default: null },
  revision: { type: Number, default: 0, min: 0 },
  escalationKey: { type: String, default: null, select: false },
}, { timestamps: true });
for (const field of ['status', 'severity', 'assigneeId']) {
  incident.index({ organizationId: 1, deletedAt: 1, [field]: 1, createdAt: -1, _id: -1 });
}
incident.index({ organizationId: 1, deletedAt: 1, createdAt: -1, _id: -1 });
incident.index({ organizationId: 1, deletedAt: 1, priority: 1, createdAt: -1, _id: -1 });
incident.index({ escalationKey: 1, _id: 1 }, {
  partialFilterExpression: { deletedAt: null, severity: { $in: ['High', 'Critical'] } },
});
incident.index({ organizationId: 1, deletedAt: 1, title: 'text', description: 'text', tags: 'text' },
  { weights: { title: 5, tags: 3, description: 1 } });
export const Incident = model('Incident', incident);

const comment = new Schema({
  organizationId: ref('Organization'),
  incidentId: ref('Incident'),
  authorId: ref('User'),
  body: { type: String, required: true, maxlength: 4000 },
}, { timestamps: true });
comment.index({ organizationId: 1, incidentId: 1, createdAt: -1, _id: -1 });
export const Comment = model('Comment', comment);

const activity = new Schema({
  organizationId: ref('Organization'),
  incidentId: ref('Incident'),
  actorId: { ...ref('User', false), required() { return !this.webhookId; } },
  webhookId: ref('Webhook', false),
  action: { type: String, required: true },
  changes: { type: Schema.Types.Mixed },
}, { timestamps: true });
activity.index({ organizationId: 1, incidentId: 1, createdAt: -1, _id: -1 });
export const ActivityLog = model('ActivityLog', activity);
