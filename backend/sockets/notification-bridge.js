import Redis from 'ioredis';
import { z } from 'zod';
import { notificationChannel } from '../services/notification-events.js';
import { id } from '../validators/accounts.js';

const event = z.strictObject({ organizationId: id, recipientId: id });
export function subscribeToNotifications(config, events) {
  if (!config.REDIS_URL) return () => {};
  const subscriber = new Redis(config.REDIS_URL, { maxRetriesPerRequest: 1, autoResubscribe: false });
  const notificationTopic = `${config.REDIS_PREFIX}:${notificationChannel}`;
  let unavailable = false;
  subscriber.on('error', () => {
    if (!unavailable) console.warn('Notification push is waiting for Redis');
    unavailable = true;
  });
  subscriber.on('ready', () => {
    unavailable = false;
    void subscriber.subscribe(notificationTopic).catch(() => {});
  });
  subscriber.on('message', (channel, value) => {
    if (channel !== notificationTopic) return;
    try {
      const decoded = event.safeParse(JSON.parse(value));
      if (decoded.success) events.emit('notification:available', decoded.data);
    } catch {
      // A malformed message cannot change notification state.
    }
  });
  return () => { subscriber.disconnect(); };
}
