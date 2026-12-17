import mongoose from 'mongoose';
import { ActivityLog, Comment, Incident } from '../models/incidents.js';
import { Membership } from '../models/accounts.js';
import { fail } from '../utils/http.js';
import { incidentEvent, updateEscalation } from './notification-events.js';

const newest = { createdAt: -1, _id: -1 };
const sortOrders = { newest, oldest: { createdAt: 1, _id: 1 }, priority: { priority: 1, ...newest } };
const summaryFields = 'title severity status priority assigneeId createdBy sourceWebhookId tags createdAt updatedAt acknowledgedAt resolvedAt';

function scope(organizationId, incidentId) {
  return { organizationId, ...(incidentId && { _id: incidentId }), deletedAt: null };
}

export async function findIncident(organizationId, incidentId, session) {
  const incident = await Incident.findOne(scope(organizationId, incidentId)).select('+escalationKey').session(session ?? null);
  if (!incident) fail(404, 'INCIDENT_NOT_FOUND', 'Incident not found.');
  return incident;
}

function publicAttachments(attachments) {
  return attachments.map(file => ({
    id: file.id, name: file.name, size: file.size, contentType: file.contentType,
    uploadedBy: file.uploadedBy, uploadedAt: file.uploadedAt,
  }));
}

export function incidentDetail(incident) {
  const { _id, organizationId, __v, deletedAt, escalationKey, attachments, ...fields } = incident.toObject();
  return { id: String(_id), ...fields, attachments: publicAttachments(incident.attachments) };
}

async function checkAssignee(organizationId, userId, session) {
  if (userId && !await Membership.exists({ organizationId, userId, role: { $ne: 'Viewer' } }).session(session)) {
    fail(400, 'INVALID_ASSIGNEE', 'Assign this incident to an Owner, Admin, or Developer in this organization.');
  }
}

async function activity(incident, actorId, action, changes, session, webhookId) {
  await ActivityLog.create([{
    organizationId: incident.organizationId, incidentId: incident.id, actorId, webhookId, action, changes,
  }], { session });
}

export async function createIncident(organizationId, actorId, fields, escalationMinutes = 60) {
  return mongoose.connection.transaction(session => recordIncident(organizationId, { actorId }, fields, escalationMinutes, session));
}

export async function recordIncident(organizationId, { actorId, webhookId }, fields, escalationMinutes, session) {
  await checkAssignee(organizationId, fields.assigneeId, session);
  const [incident] = await Incident.create([{
    ...fields, organizationId, createdBy: actorId, sourceWebhookId: webhookId,
  }], { session });
  await activity(incident, actorId, 'created', {
    severity: { to: incident.severity }, priority: { to: incident.priority },
    ...(incident.assigneeId && { assigneeId: { to: incident.assigneeId } }),
  }, session, webhookId);
  const type = incident.severity === 'Critical' ? 'incident_critical' : 'incident_created';
  const recipientId = incident.assigneeId && !incident.assigneeId.equals(actorId) ? incident.assigneeId : null;
  await incidentEvent(incident, type, session, { actorId, excludeUserId: recipientId });
  if (recipientId) await incidentEvent(incident, 'incident_assigned', session, { actorId, recipientId });
  await updateEscalation(incident, escalationMinutes, session);
  if (incident.isModified('escalationKey')) await incident.save({ session });
  return incidentDetail(incident);
}

export async function pageOf(model, filter, options, projection, sort = newest) {
  const { page, limit } = options;
  const [rows, total] = await Promise.all([
    model.find(filter, projection).sort(sort).skip((page - 1) * limit).limit(limit).lean(),
    model.countDocuments(filter),
  ]);
  return {
    items: rows.map(({ _id, ...row }) => ({ id: String(_id), ...row })),
    page, limit, total, totalPages: Math.ceil(total / limit),
  };
}

export function listIncidents(organizationId, options) {
  const filter = scope(organizationId);
  if (options.severity) filter.severity = options.severity;
  if (options.status) filter.status = options.status;
  if (options.assigneeId) filter.assigneeId = options.assigneeId === 'unassigned' ? null : options.assigneeId;
  if (options.search) filter.$text = { $search: options.search };
  return pageOf(Incident, filter, options, summaryFields, sortOrders[options.sort]);
}

export async function updateIncident(organizationId, incidentId, actorId, { expectedRevision, ...fields }, escalationMinutes = 60) {
  return mongoose.connection.transaction(async session => {
    const incident = await findIncident(organizationId, incidentId, session);
    if (expectedRevision !== undefined && expectedRevision !== incident.revision) {
      fail(409, 'STALE_INCIDENT', 'This incident changed. Reopen the edit form and try again.');
    }
    if (Object.hasOwn(fields, 'assigneeId')) await checkAssignee(organizationId, fields.assigneeId, session);
    const changes = {};
    for (const [field, value] of Object.entries(fields)) {
      const before = incident[field];
      if (field === 'tags' ? JSON.stringify(before) === JSON.stringify(value) : String(before) === String(value)) continue;
      incident[field] = value;
      changes[field] = ['description', 'errorLogs'].includes(field) ? { edited: true } : { from: before, to: value };
    }
    if (!Object.keys(changes).length) return { incident: incidentDetail(incident), modified: false };
    if (changes.status) {
      const now = new Date();
      if (incident.status !== 'Open' && !incident.acknowledgedAt) incident.acknowledgedAt = now;
      incident.resolvedAt = incident.status === 'Resolved' ? now : null;
    }
    incident.revision++;
    const recipientId = changes.assigneeId && incident.assigneeId && !incident.assigneeId.equals(actorId) ? incident.assigneeId : null;
    if (changes.severity && incident.severity === 'Critical') {
      await incidentEvent(incident, 'incident_critical', session, { actorId, excludeUserId: recipientId });
    }
    if (recipientId) await incidentEvent(incident, 'incident_assigned', session, { actorId, recipientId });
    if (changes.status && incident.status === 'Resolved') {
      await incidentEvent(incident, 'incident_resolved', session, { actorId, excludeUserId: recipientId });
    }
    await updateEscalation(incident, escalationMinutes, session);
    await incident.save({ session });
    await activity(incident, actorId, 'updated', changes, session);
    return { incident: incidentDetail(incident), modified: true, assignmentChanged: Object.hasOwn(changes, 'assigneeId') };
  });
}

export async function deleteIncident(organizationId, incidentId, actorId) {
  await mongoose.connection.transaction(async session => {
    const incident = await findIncident(organizationId, incidentId, session);
    incident.deletedAt = new Date();
    await incident.save({ session });
    await activity(incident, actorId, 'deleted', undefined, session);
  });
}

export async function addComment(organizationId, incidentId, actorId, body) {
  return mongoose.connection.transaction(async session => {
    const incident = await Incident.findOneAndUpdate(scope(organizationId, incidentId), {
      $set: { updatedAt: new Date() },
    }, { session });
    if (!incident) fail(404, 'INCIDENT_NOT_FOUND', 'Incident not found.');
    const [comment] = await Comment.create([{ organizationId, incidentId, authorId: actorId, body }], { session });
    await activity(incident, actorId, 'commented', { commentId: { to: comment.id } }, session);
    return { id: comment.id, authorId: comment.authorId, body, createdAt: comment.createdAt };
  });
}

export async function addAttachment(organizationId, incidentId, actorId, metadata) {
  return mongoose.connection.transaction(async session => {
    const incident = await findIncident(organizationId, incidentId, session);
    if (incident.attachments.length >= 20) fail(409, 'ATTACHMENT_LIMIT', 'This incident already has 20 attachments.');
    incident.attachments.push({ ...metadata, uploadedBy: actorId, uploadedAt: new Date() });
    await incident.save({ session });
    await activity(incident, actorId, 'attachment_added', { filename: { to: metadata.name } }, session);
    return publicAttachments(incident.attachments).at(-1);
  });
}

export function hasStoredAttachment(organizationId, incidentId, storageId) {
  return Incident.exists({
    organizationId, _id: incidentId, 'attachments.storageId': storageId,
  }).readConcern('majority');
}
