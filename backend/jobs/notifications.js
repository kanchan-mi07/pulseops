import { randomUUID } from 'node:crypto';
import pino from 'pino';
import { Queue, Worker } from 'bullmq';
import Redis from 'ioredis';
import { Membership, User } from '../models/accounts.js';
import { Incident } from '../models/incidents.js';
import { Notification, OutboxEvent } from '../models/notifications.js';
import { notificationChannel, notificationLabels, scheduleExistingEscalations } from '../services/notification-events.js';

const queueName = 'pulseops-notifications';
const attempts = 6;
const outboxRetention = 30 * 86400000;
const emailLease = 45000;
const republishAfter = 15 * 60000;

async function recipients(event, incident) {
  const filter = { organizationId: event.organizationId };
  if (event.recipientId) {
    filter.userId = event.recipientId;
  } else if (event.type === 'incident_escalated') {
    filter.$or = [{ role: { $in: ['Owner', 'Admin'] } }];
    if (incident.assigneeId) filter.$or.push({ userId: incident.assigneeId });
  } else {
    filter.userId = { $nin: [event.actorId, event.excludeUserId].filter(Boolean) };
  }
  const members = await Membership.find(filter).select('userId').lean();
  return User.find({ _id: { $in: members.map(member => member.userId) } }).select('email').lean();
}

async function deliverEmail(notification, person, event, mail, origin, now) {
  if (!mail) {
    await Notification.updateOne({ _id: notification._id, emailStatus: 'pending' }, { emailStatus: 'disabled' });
    return;
  }
  if (notification.emailStatus !== 'pending') return;
  if (!await Membership.exists({ organizationId: event.organizationId, userId: person._id })) {
    await Notification.updateOne({ _id: notification._id, emailStatus: 'pending' }, { emailStatus: 'skipped' });
    return;
  }
  const lease = randomUUID();
  const locked = await Notification.updateOne({
    _id: notification._id, emailStatus: 'pending',
    $or: [{ emailLeaseUntil: null }, { emailLeaseUntil: { $lte: now } }],
  }, { emailLeaseId: lease, emailLeaseUntil: new Date(now.getTime() + emailLease) });
  if (!locked.modifiedCount) {
    if (await Notification.exists({ _id: notification._id, emailStatus: 'pending' })) throw new Error('Email delivery still in progress');
    return;
  }
  try {
    const label = notificationLabels[event.type];
    await mail({
      to: person.email, subject: `${label}: ${event.title}`,
      text: `${label}: ${event.title}\n\nOpen PulseOps: ${origin}/app/incidents/${event.incidentId}?organization=${event.organizationId}`,
      messageId: `<pulseops-${notification._id}@pulseops.local>`,
    });
    await Notification.updateOne({ _id: notification._id, emailLeaseId: lease }, {
      $set: { emailStatus: 'sent' }, $unset: { emailLeaseId: '', emailLeaseUntil: '' },
    });
  } catch (error) {
    await Notification.updateOne({ _id: notification._id, emailLeaseId: lease }, {
      $unset: { emailLeaseId: '', emailLeaseUntil: '' },
    });
    throw error;
  }
}

export function notificationProcessor({ mail, origin, publish, logger, clock = () => new Date() }) {
  return async eventId => {
    const now = clock();
    const event = await OutboxEvent.findOne({ _id: eventId, availableAt: { $lte: now }, completedAt: null });
    if (!event) return;
    const incident = await Incident.findOne({ _id: event.incidentId, organizationId: event.organizationId, deletedAt: null })
      .select('assigneeId escalationKey status severity');
    const valid = incident && (event.type !== 'incident_escalated' ||
      (incident.status !== 'Resolved' && ['High', 'Critical'].includes(incident.severity) && incident.escalationKey === event.escalationKey));
    if (valid && (event.type !== 'incident_assigned' || incident.assigneeId?.equals(event.recipientId))) {
      const delivery = [];
      for (const person of await recipients(event, incident)) {
        const key = { organizationId: event.organizationId, recipientId: person._id, eventId: event.id };
        const result = await Notification.findOneAndUpdate(key, {
          $setOnInsert: { incidentId: event.incidentId, type: event.type, title: event.title },
        }, { upsert: true, returnDocument: 'after', includeResultMetadata: true });
        const notification = result.value;
        if (!result.lastErrorObject.updatedExisting && publish) {
          try {
            await publish({ organizationId: String(event.organizationId), recipientId: String(person._id) });
          } catch {
            logger?.warn('Notification push unavailable; unread state can be refreshed over HTTP');
          }
        }
        delivery.push({ notification, person });
      }
      let failed = false;
      for (const { notification, person } of delivery) {
        try {
          await deliverEmail(notification, person, event, mail, origin, clock());
        } catch {
          failed = true;
        }
      }
      if (failed) throw new Error('One or more notification emails could not be delivered');
    }
    await OutboxEvent.updateOne({ _id: event.id, completedAt: null }, {
      $set: { completedAt: now, expiresAt: new Date(now.getTime() + outboxRetention) },
      $unset: { failedAt: '' },
    });
  };
}

export async function dispatchAvailable(queue, now = new Date()) {
  const pending = await OutboxEvent.find({
    completedAt: null, failedAt: null, availableAt: { $lte: now },
    $or: [{ queuedAt: null }, { queuedAt: { $lte: new Date(now.getTime() - republishAfter) } }],
  }).sort({ availableAt: 1, _id: 1 }).select('_id').limit(100).lean();
  if (!pending.length) return;
  await queue.addBulk(pending.map(({ _id }) => ({
    name: 'deliver', data: { eventId: String(_id) }, opts: { jobId: `event-${_id}` },
  })));
  await OutboxEvent.updateMany({ _id: { $in: pending.map(event => event._id) }, completedAt: null },
    { queuedAt: now });
}

export function startNotificationWorker(config, mail) {
  const logger = pino({ level: 'info' });
  const producer = new Redis(config.REDIS_URL, { maxRetriesPerRequest: 1, enableOfflineQueue: false });
  const consumer = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });
  for (const redis of [producer, consumer]) redis.on('error', () => logger.warn('Notification worker Redis connection unavailable'));
  const prefix = config.REDIS_PREFIX ?? 'pulseops';
  const queue = new Queue(queueName, {
    connection: producer, prefix, defaultJobOptions: {
      attempts, backoff: { type: 'exponential', delay: 5000 },
      removeOnComplete: { age: 86400 }, removeOnFail: { age: 30 * 86400 },
    },
  });
  const processEvent = notificationProcessor({
    mail, logger, origin: config.APP_ORIGIN,
    publish: event => producer.publish(`${prefix}:${notificationChannel}`, JSON.stringify(event)),
  });
  const worker = new Worker(queueName, job => processEvent(job.data.eventId), { connection: consumer, prefix, concurrency: 4 });
  worker.on('error', () => logger.warn('Notification worker encountered a queue error'));
  queue.on('error', () => logger.warn('Notification dispatcher encountered a queue error'));
  worker.on('failed', (job) => {
    if (!job || job.attemptsMade < attempts) return;
    const now = new Date();
    void OutboxEvent.updateOne({ _id: job.data.eventId, completedAt: null }, {
      failedAt: now, expiresAt: new Date(now.getTime() + outboxRetention),
    }).catch(() => logger.error('Could not record failed notification event'));
    logger.error({ jobId: job.id }, 'Notification job exhausted its retries');
  });
  let active = true;
  let pending;
  let lastBackfill = 0;
  async function tick() {
    if (!active || pending || producer.status !== 'ready') return;
    pending = (async () => {
      if (Date.now() - lastBackfill >= 60000) {
        await scheduleExistingEscalations(config.ESCALATION_MINUTES);
        lastBackfill = Date.now();
      }
      await dispatchAvailable(queue);
    })().catch(() => logger.warn('Notification dispatch will retry')).finally(() => { pending = undefined; });
  }
  const timer = setInterval(tick, 3000);
  producer.on('ready', tick);
  void tick();
  return async () => {
    active = false;
    clearInterval(timer);
    producer.off('ready', tick);
    await pending;
    await worker.close();
    await queue.close();
    producer.disconnect();
    consumer.disconnect();
  };
}
