import type { StopWatching, Watcher } from '../../shared/watcher.ts';

/** What Google documents for a free account. */
export const DEFAULT_LIMIT = 100;
export const HIGHEST_LIMIT = 400;

export interface DailyLimitStore {
  /** A missing or damaged limit is 100, but a failed read is an error and never 100. */
  get(): Promise<number>;
  /** Gives the same number as get(), and each change. */
  watch(watcher: Watcher<number>): StopWatching;
  /** When two devices save, the last one wins. */
  save(limit: number): Promise<void>;
}

export interface DailyLimitServices {
  dailyLimit: DailyLimitStore;
}

export type SaveLimitResult = { status: 'saved'; limit: number } | { status: 'invalid' };

export const isDailyLimit = (value: unknown): value is number =>
  Number.isInteger(value) && Number(value) >= 1 && Number(value) <= HIGHEST_LIMIT;

/** Checks the limit that the database holds. */
export const readDailyLimit = (saved: unknown): number =>
  isDailyLimit(saved) ? saved : DEFAULT_LIMIT;

/** A restore must not allow more emails than now, because some were perhaps already sent today. */
export const limitAfterRestore = (inBackup: number, current: unknown): number =>
  Math.min(inBackup, readDailyLimit(current));

/** The whole number that was typed, which can be too high. Only the digits 0 to 9 are clear enough. */
export function readTyped(typed: string): number | undefined {
  const digits = typed.trim();
  return /^[0-9]+$/.test(digits) ? Number(digits) : undefined;
}

export async function saveDailyLimit(
  { dailyLimit }: DailyLimitServices,
  typed: string,
): Promise<SaveLimitResult> {
  const limit = readTyped(typed);
  if (!isDailyLimit(limit)) return { status: 'invalid' };
  await dailyLimit.save(limit);
  return { status: 'saved', limit };
}

export const daysToSend = (emails: number, limit: number): number => Math.ceil(emails / limit);

/**
 * The day on which the last email is expected, or undefined without emails. `waitingFirst` is the
 * number of emails that other running campaigns still have to send.
 *
 * It counts calendar days in the time zone of this device, starting today, so a clock change
 * cannot shift the date. It is only an estimate: the cloud job counts the last 24 hours, so
 * emails that were already sent today, or a start late in the evening, can make it a day later.
 */
export function estimateFinish({
  emails,
  waitingFirst,
  limit,
  now,
}: {
  emails: number;
  waitingFirst: number;
  limit: number;
  now: Date;
}): Date | undefined {
  if (emails <= 0) return undefined;
  // Damaged counts can add up to less than 0.
  const days = daysToSend(Math.max(waitingFirst, 0) + emails, limit);
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + days - 1);
}
