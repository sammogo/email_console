import { readDailyLimit, type DailyLimitStore } from '../../modules/sending/daily-limit.ts';
import { fakeError } from './fake-error.ts';

/** Keeps the daily limit in memory, and can imitate a lost connection. */
export class FakeDailyLimit implements DailyLimitStore {
  offline = false;
  /** What the database holds, which can be damaged. */
  saved: unknown;

  async get(): Promise<number> {
    await this.#connect();
    return readDailyLimit(this.saved);
  }

  async save(limit: number): Promise<void> {
    await this.#connect();
    this.saved = limit;
  }

  #connect(): Promise<void> {
    return this.offline
      ? Promise.reject(fakeError('unavailable', 'No connection.'))
      : Promise.resolve();
  }
}
