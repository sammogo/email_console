import type { Sender, SenderStore } from '../../modules/sending/sending-account.ts';
import { fakeError } from './fake-error.ts';

/** Keeps the connected accounts and the choice in memory, and can imitate a lost connection. */
export class FakeSenders implements SenderStore {
  offline = false;
  /** Counts the documents that were read. */
  reads = 0;
  entries: Sender[] = [];
  chosen: string | undefined;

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
