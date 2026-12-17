import mongoose from 'mongoose';
import { createServer } from 'node:http';
import { EventEmitter } from 'node:events';
import { readConfig } from './config/env.js';
import { createApp } from './app.js';
import { attachCollaboration } from './sockets/collaboration.js';
import { subscribeToNotifications } from './sockets/notification-bridge.js';
import { startRuntime } from './utils/startup.js';

await startRuntime('API', async () => {
  const config = readConfig();
  await mongoose.connect(config.MONGODB_URI, { serverSelectionTimeoutMS: 10000 });
  await Promise.all(Object.values(mongoose.models).map(model => model.init()));
  const events = new EventEmitter();
  const server = createServer(createApp(config, { events }));
  const io = attachCollaboration(server, config, events);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.PORT, config.HOST, () => {
      server.off('error', reject);
      resolve();
    });
  });
  const unsubscribe = subscribeToNotifications(config, events);
  console.info(`PulseOps API listening on port ${config.PORT}`);
  return async () => { unsubscribe(); await io.close(); };
});
