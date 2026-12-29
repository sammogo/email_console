import type { Entry, SuppressionStore } from '../../modules/suppression/do-not-send.ts';
import { fakeError } from './fake-error.ts';

/** Keeps the do-not-send list in memory, counts reads, and can imitate a lost connection. */
export class FakeSuppressions implements SuppressionStore {
  offline = false;
  reads = 0;
  /** By customer ID. */
  readonly entries = new Map<string, Exclude<Entry, undefined>>();

  get(customerId: string): Promise<Entry> {
    if (this.offline) return Promise.reject(fakeError('unavailable', 'No connection.'));
    this.reads += 1;
    return Promise.resolve(this.entries.get(customerId));
  }

  list(): Promise<ReadonlyMap<string, Entry>> {
    if (this.offline) return Promise.reject(fakeError('unavailable', 'No connection.'));
    this.reads += this.entries.size;
    return Promise.resolve(new Map(this.entries));
  }

  async update(customerId: string, change: (entry: Entry) => Entry): Promise<Entry> {
    await this.get(customerId);
    const after = change(this.entries.get(customerId));
    if (after) this.entries.set(customerId, after);
    else this.entries.delete(customerId);
    return after;
  }
}
