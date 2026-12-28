import { doc, getDocFromServer, type Firestore } from 'firebase/firestore';
import type { BusinessDetails, BusinessStore } from '../modules/campaigns/business-details.ts';
import { saveTogether } from './firebase-transaction.ts';

const NOTHING: BusinessDetails = { name: '', address: '', email: '', phone: '' };

/** `settings/business` holds the business details. */
export class FirebaseBusiness implements BusinessStore {
  readonly #database: Firestore;

  constructor(database: Firestore) {
    this.#database = database;
  }

  async get(): Promise<BusinessDetails> {
    const entry = await getDocFromServer(this.#entry());
    return { ...NOTHING, ...(entry.data() as Partial<BusinessDetails> | undefined) };
  }

  save(details: BusinessDetails): Promise<void> {
    // Without a connection a transaction fails, while setDoc() would wait without an end.
    return saveTogether(this.#database, (transaction) => {
      transaction.set(this.#entry(), details);
      return Promise.resolve();
    });
  }

  #entry() {
    return doc(this.#database, 'settings', 'business');
  }
}
