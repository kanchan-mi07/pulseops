import mongoose from 'mongoose';
import { ZodError } from 'zod';

export async function startRuntime(component, start) {
  try {
    const stop = await start();
    let stopping = false;
    async function shutdown() {
      if (stopping) return;
      stopping = true;
      try {
        await stop();
      } catch {
        console.error(`PulseOps ${component} shutdown failed.`);
        process.exitCode = 1;
      } finally {
        await mongoose.disconnect().catch(() => { process.exitCode = 1; });
      }
    }
    process.once('SIGTERM', shutdown);
    process.once('SIGINT', shutdown);
  } catch (error) {
    if (error instanceof ZodError) {
      const keys = [...new Set(error.issues.map(issue => issue.path.join('.')))].join(', ');
      console.error(`PulseOps ${component} configuration is invalid: ${keys}`);
    } else {
      console.error(`PulseOps ${component} could not start. Check service availability and configuration.`);
    }
    await mongoose.disconnect().catch(() => {});
    process.exitCode = 1;
  }
}
