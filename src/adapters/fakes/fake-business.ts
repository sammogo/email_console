import type { BusinessDetails, BusinessStore } from '../../modules/campaigns/business-details.ts';
import { fakeError } from './fake-error.ts';

/** Keeps the business details in memory, counts reads, and can imitate a lost connection. */
export class FakeBusiness implements BusinessStore {
  offline = false;
  reads = 0;
  #details: BusinessDetails = { name: '', address: '', email: '', phone: '' };

  async get(): Promise<BusinessDetails> {
    await this.#connect();
    this.reads += 1;
    return this.#details;
  }

  async save(details: BusinessDetails): Promise<void> {
    await this.#connect();
    this.#details = details;
  }

  #connect(): Promise<void> {
    return this.offline
      ? Promise.reject(fakeError('unavailable', 'No connection.'))
      : Promise.resolve();
  }
}
