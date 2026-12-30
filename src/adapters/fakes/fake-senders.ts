import type { Sender, SenderStore } from '../../modules/sending/sending-account.ts';
import type { StopWatching, Watcher } from '../../shared/watcher.ts';
import { fakeError } from './fake-error.ts';
import { FakeWatching } from './fake-watching.ts';

/** Keeps the connected accounts and the choice in memory, and can imitate a lost connection. */
export class FakeSenders implements SenderStore {
  offline = false;
  /** Counts the documents that were read. */
  reads = 0;
  entries: Sender[] = [];
  chosen: string | undefined;
  readonly watching = new FakeWatching();

  async list(): Promise<Sender[]> {
    await this.#connect();
    this.reads += this.entries.length;
    return [...this.entries];
  }

  async chosenId(): Promise<string | undefined> {
    await this.#connect();
    this.reads += 1;
    return this.chosen;
  }

  async get(id: string): Promise<Sender | undefined> {
    await this.#connect();
    this.reads += 1;
    return this.entries.find((entry) => entry.id === id);
  }

  watchChosenId(watcher: Watcher<string | undefined>): StopWatching {
    return this.#watch(() => this.chosen, watcher);
  }

  watchSender(id: string, watcher: Watcher<Sender | undefined>): StopWatching {
    return this.#watch(() => this.entries.find((entry) => entry.id === id), watcher);
  }

  #watch<T>(read: () => T, watcher: Watcher<T>): StopWatching {
    const onRead = () => (this.reads += 1);
    return this.watching.watch({ read, onRead, isOffline: () => this.offline }, watcher);
  }

  async choose(id: string): Promise<void> {
    await this.#connect();
    this.chosen = id;
  }

  #connect(): Promise<void> {
    return this.offline
      ? Promise.reject(fakeError('unavailable', 'No connection.'))
      : Promise.resolve();
  }
}
