/** Runs the built cloud worker locally, the way Google Apps Script would. */
import { createContext, runInContext } from 'node:vm';

export interface LoadedWorker {
  runQueue: () => unknown;
}

/**
 * Loads the built file with only the given globals. Like Apps Script, it has no
 * fetch, timers, require or browser features, so the worker cannot use the internet.
 */
export function loadWorker(code: string, globals: Record<string, unknown> = {}): LoadedWorker {
  const context = createContext({ ...globals });
  runInContext(code, context, { filename: 'Code.js' });
  if (typeof context.runQueue !== 'function') {
    throw new Error('The worker must declare a top-level function called runQueue.');
  }
  return { runQueue: context.runQueue as () => unknown };
}

export interface Timer {
  advanceMinutes(minutes: number): void;
}

/** Runs a job on a schedule with a fake clock, so days pass instantly. */
export function runOnTimer(
  job: () => void,
  clock: Timer,
  schedule: { everyMinutes: number; forDays: number },
): { runs: number; errors: string[] } {
  const runs = Math.floor((schedule.forDays * 24 * 60) / schedule.everyMinutes);
  const errors: string[] = [];
  for (let run = 0; run < runs; run++) {
    try {
      job();
    } catch (error) {
      // A crash ends one run. The timer still starts the next one.
      errors.push(String(error));
    }
    clock.advanceMinutes(schedule.everyMinutes);
  }
  return { runs, errors };
}
