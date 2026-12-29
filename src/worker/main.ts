import { connectJob } from '../adapters/apps-script/connect-job.ts';
import { appsScript, type AppsScript } from '../adapters/apps-script/globals.ts';
import { systemClock } from '../adapters/system-clock.ts';
import { safeMessage } from '../modules/sending/job-problem.ts';
import { sendQueue } from '../modules/sending/send-queue.ts';
import type { Clock } from '../shared/clock.ts';

/** The cloud job that Google Apps Script runs on a timer. It sends the waiting emails. */
export function runQueue(
  apps: AppsScript = appsScript(),
  clock: Clock = systemClock,
): { sent: number } {
  try {
    const lock = apps.LockService.getScriptLock();
    // Another run of this copy is still busy. The timer starts the next one soon.
    if (!lock.tryLock(0)) return { sent: 0 };
    try {
      return sendQueue({ ...connectJob(apps), clock });
    } finally {
      lock.releaseLock();
    }
  } catch (error) {
    // Google logs what is thrown here, so the original error must not be attached.
    throw new Error(safeMessage(error));
  }
}
