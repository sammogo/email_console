import type { LinkRequests } from '../../modules/suppression/link-requests.ts';
import { fakeError } from './fake-error.ts';

/** Keeps requests in memory like the database rules, and can imitate a bad connection. */
export class FakeLinkRequests implements LinkRequests {
  offline = false;
  /** Saves the next request, but then loses the connection before the answer arrives. */
  loseNextAnswer = false;
  /** How often something tried to save. */
  tries = 0;
  readonly saved = new Set<string>();
  readonly #codes: readonly string[];

  /** Expects the codes that belong to customers. */
  constructor(codes: readonly string[]) {
    this.#codes = codes;
  }

  async exists(code: string): Promise<boolean> {
    await this.#connect();
    return this.saved.has(code);
  }

  async save(code: string): Promise<boolean> {
    this.tries += 1;
    await this.#connect();
    if (!this.#codes.includes(code) || this.saved.has(code)) return false;
    this.saved.add(code);
    if (this.loseNextAnswer) {
      this.loseNextAnswer = false;
      this.offline = true;
      await this.#connect();
    }
    return true;
  }

  #connect(): Promise<void> {
    return this.offline
      ? Promise.reject(fakeError('unavailable', 'No connection.'))
      : Promise.resolve();
  }
}
