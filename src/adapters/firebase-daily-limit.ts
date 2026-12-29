import { doc, getDocFromServer, type Firestore } from 'firebase/firestore';
import { readDailyLimit, type DailyLimitStore } from '../modules/sending/daily-limit.ts';
import { saveTogether } from './firebase-transaction.ts';

/** `settings/sending` holds the daily limit. The cloud job reads the same field. */
export class FirebaseDailyLimit implements DailyLimitStore {
  readonly #database: Firestore;

  constructor(database: Firestore) {
    this.#database = database;
  }

  async get(): Promise<number> {
    return readDailyLimit((await getDocFromServer(this.#entry())).data()?.['dailyLimit']);
  }

  save(dailyLimit: number): Promise<void> {
    // Without a connection a transaction fails, while setDoc() would wait without an end.
    return saveTogether(this.#database, (transaction) => {
      transaction.set(this.#entry(), { dailyLimit });
      return Promise.resolve();
    });
  }

  #entry() {
    return doc(this.#database, 'settings', 'sending');
  }
}
