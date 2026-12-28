import type { Access } from '../../modules/access/access.ts';
import { fakeError } from './fake-error.ts';

/** Signs in without Firebase, and can imitate a lost connection. */
export class FakeAccess implements Access {
  offline = false;
  readonly #approved: ReadonlySet<string>;
  readonly #listeners = new Set<(address: string | null) => void>();
  #account: string | null = null;

  constructor(approved: readonly string[]) {
    this.#approved = new Set(approved);
  }

  onAccount(listener: (address: string | null) => void): () => void {
    this.#listeners.add(listener);
    listener(this.#account);
    return () => this.#listeners.delete(listener);
  }

  isApproved(address: string): Promise<boolean> {
    if (this.offline) return Promise.reject(fakeError('unavailable', 'No connection.'));
    return Promise.resolve(this.#approved.has(address));
  }

  signIn(address = 'owner@example.com'): Promise<void> {
    if (this.offline) return Promise.reject(fakeError('unavailable', 'No connection.'));
    this.#change(address.toLowerCase());
    return Promise.resolve();
  }

  signOut(): Promise<void> {
    this.#change(null);
    return Promise.resolve();
  }

  #change(account: string | null): void {
    this.#account = account;
    for (const listener of this.#listeners) listener(account);
  }
}
