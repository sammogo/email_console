import { connectJob } from '../adapters/apps-script/connect-job.ts';
import { appsScript, type AppsScript } from '../adapters/apps-script/globals.ts';
import { safeMessage } from '../modules/sending/job-problem.ts';

/** The cloud job that Google Apps Script runs on a timer. It reads the queue, but sends nothing yet. */
export function runQueue(apps: AppsScript = appsScript()): { sent: number } {
  try {
    const lock = apps.LockService.getScriptLock();
    // Another run of this copy is still busy. The timer starts the next one soon.
    if (!lock.tryLock(0)) return { sent: 0 };
    try {
      const { database } = connectJob(apps);
      // EC-027 sends these campaigns.
      database.find({ collection: 'campaigns', field: 'status', is: 'running', limit: 100 });
      return { sent: 0 };
    } finally {
      lock.releaseLock();
    }
  } catch (error) {
    // Google logs what is thrown here, so the original error must not be attached.
    throw new Error(safeMessage(error));
  }
}
