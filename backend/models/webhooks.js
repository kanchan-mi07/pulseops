import mongoose from 'mongoose';

const { Schema, model } = mongoose;
const ref = name => ({ type: Schema.Types.ObjectId, ref: name, required: true });

const webhook = new Schema({
  organizationId: ref('Organization'),
  createdBy: ref('User'),
  name: { type: String, required: true, maxlength: 80 },
  secretHash: { type: String, required: true, select: false },
  enabled: { type: Boolean, default: true },
  lastReceivedAt: Date,
}, { timestamps: true });
webhook.index({ organizationId: 1, createdAt: -1, _id: -1 });
export const Webhook = model('Webhook', webhook);

const delivery = new Schema({
  organizationId: ref('Organization'),
  webhookId: ref('Webhook'),
  incidentId: ref('Incident'),
  key: { type: String, required: true, maxlength: 128 },
  payloadHash: { type: String, required: true, select: false },
}, { timestamps: true });
delivery.index({ organizationId: 1, webhookId: 1, key: 1 }, { unique: true });
delivery.index({ organizationId: 1, webhookId: 1, createdAt: -1, _id: -1 });
export const WebhookDelivery = model('WebhookDelivery', delivery);
