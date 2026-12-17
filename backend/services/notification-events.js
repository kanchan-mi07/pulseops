import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { Incident } from '../models/incidents.js';
import { OutboxEvent } from '../models/notifications.js';

export const notificationLabels = {
  incident_created: 'New incident',
  incident_critical: 'Critical incident',
  incident_assigned: 'Incident assigned to you',
  incident_resolved: 'Incident resolved',
  incident_escalated: 'Unresolved incident escalated',
};
export const notificationChannel = 'pulseops.notification.v1';

export function incidentEvent(incident, type, session, { availableAt = new Date(), ...fields } = {}) {
  return OutboxEvent.create([{
    organizationId: incident.organizationId,
    incidentId: incident.id,
    title: incident.title,
    type, availableAt, ...fields,
  }], { session });
}

export async function updateEscalation(incident, minutes, session, anchor = new Date()) {
  const eligible = !incident.deletedAt && incident.status !== 'Resolved' && ['High', 'Critical'].includes(incident.severity);
  if (!eligible) { incident.escalationKey = null; return; }
  if (incident.escalationKey) return;
  incident.escalationKey = randomUUID();
  await incidentEvent(incident, 'incident_escalated', session, {
    escalationKey: incident.escalationKey,
    availableAt: new Date(anchor.valueOf() + minutes * 60000),
  });
}

export async function scheduleExistingEscalations(minutes) {
  const filter = { deletedAt: null, status: { $ne: 'Resolved' }, severity: { $in: ['High', 'Critical'] }, escalationKey: null };
  const candidates = await Incident.find(filter).select('_id').sort({ _id: 1 }).limit(50).lean();
  for (const candidate of candidates) {
    await mongoose.connection.transaction(async session => {
      const incident = await Incident.findOne({ ...filter, _id: candidate._id }).session(session);
      if (!incident) return;
      await updateEscalation(incident, minutes, session, incident.createdAt);
      await incident.save({ session, timestamps: false });
    });
  }
}
