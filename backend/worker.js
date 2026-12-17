import mongoose from 'mongoose';
import { readConfig } from './config/env.js';
import { startNotificationWorker } from './jobs/notifications.js';
import { makeMailer } from './services/mail.js';
import { startRuntime } from './utils/startup.js';

await startRuntime('notification worker', async () => {
  const config = readConfig();
  if (!config.REDIS_URL) {
    console.error('Set REDIS_URL before starting the notification worker.');
    throw new Error('Missing worker Redis configuration');
  }
  await mongoose.connect(config.MONGODB_URI, { serverSelectionTimeoutMS: 10000 });
  await Promise.all(Object.values(mongoose.models).map(model => model.init()));
  const stop = startNotificationWorker(config, makeMailer(config));
  console.info('PulseOps notification worker started');
  return stop;
});
