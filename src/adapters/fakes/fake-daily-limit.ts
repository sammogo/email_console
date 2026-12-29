import { readDailyLimit, type DailyLimitStore } from '../../modules/sending/daily-limit.ts';
import type { StopWatching, Watcher } from '../../shared/watcher.ts';
import { fakeError } from './fake-error.ts';
import { FakeWatching } from './fake-watching.ts';

/** Keeps the daily limit in memory, and can imitate a lost connection. */
export class FakeDailyLimit implements DailyLimitStore {
  offline = false;
  /** What the database holds, which can be damaged. */
  saved: unknown;
  /** How often a watcher read the limit. */
  reads = 0;
  readonly watching = new FakeWatching();

  async get(): Promise<number> {
    await this.#connect();
    return readDailyLimit(this.saved);
  }

  watch(watcher: Watcher<number>): StopWatching {
    const read = () => readDailyLimit(this.saved);
    const onRead = () => (this.reads += 1);
    return this.watching.watch({ read, onRead, isOffline: () => this.offline }, watcher);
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
