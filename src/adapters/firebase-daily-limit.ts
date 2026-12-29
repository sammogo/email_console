import { doc, getDocFromServer, type DocumentSnapshot, type Firestore } from 'firebase/firestore';
import { readDailyLimit, type DailyLimitStore } from '../modules/sending/daily-limit.ts';
import type { StopWatching, Watcher } from '../shared/watcher.ts';
import { saveTogether } from './firebase-transaction.ts';
import { watchEntry } from './firebase-watch.ts';

const readLimit = (entry: DocumentSnapshot) => readDailyLimit(entry.data()?.['dailyLimit']);

/** `settings/sending` holds the daily limit. The cloud job reads the same field. */
export class FirebaseDailyLimit implements DailyLimitStore {
  readonly #database: Firestore;

  constructor(database: Firestore) {
    this.#database = database;
  }

  async get(): Promise<number> {
    return readLimit(await getDocFromServer(this.#entry()));
  }

  watch(watcher: Watcher<number>): StopWatching {
    return watchEntry(this.#entry(), watcher, readLimit);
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
