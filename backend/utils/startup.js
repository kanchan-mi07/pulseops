import mongoose from 'mongoose';
import { ZodError } from 'zod';

export async function startRuntime(component, start) {
  let stage = 'initialization';
  try {
    const stop = await start(value => { stage = value; });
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
      const type = /^[A-Za-z][A-Za-z0-9]{0,60}$/.test(error?.name) ? error.name : 'Error';
      const code = error?.code;
      const details = Number.isInteger(code) || /^[A-Z][A-Z0-9_]{1,30}$/.test(code)
        ? `${type}, code ${code}`
        : type;
      console.error(`PulseOps ${component} could not start during ${stage} (${details}).`);
    }
    await mongoose.disconnect().catch(() => {});
    process.exitCode = 1;
  }
}
