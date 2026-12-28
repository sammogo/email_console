import { FirebaseError } from 'firebase/app';
import {
  doc,
  getDocFromServer,
  runTransaction,
  Timestamp,
  type DocumentSnapshot,
  type Firestore,
} from 'firebase/firestore';
import {
  readEntry,
  type Entry,
  type SuppressionStore,
} from '../modules/suppression/do-not-send.ts';

/** `suppressions/{customerId}` holds why an address is blocked. */
export class FirebaseSuppressions implements SuppressionStore {
  readonly #database: Firestore;

  constructor(database: Firestore) {
    this.#database = database;
  }

  async get(customerId: string): Promise<Entry> {
    return toEntry(await getDocFromServer(this.#document(customerId)));
  }

  async update(customerId: string, change: (entry: Entry) => Entry): Promise<Entry> {
    try {
      return await this.#save(customerId, change);
    } catch (error) {
      // When another device saves at the same moment, the rules compare this change with the newer
      // entry and can refuse it. Firestore does not repeat that, so read the entry again once.
      if (!(error instanceof FirebaseError) || error.code !== 'permission-denied') throw error;
      return this.#save(customerId, change);
    }
  }

  #save(customerId: string, change: (entry: Entry) => Entry): Promise<Entry> {
    return runTransaction(this.#database, async (transaction) => {
      const document = this.#document(customerId);
      const before = toEntry(await transaction.get(document));
      const after = change(before);
      if (after === before || after === 'damaged') return after;
      if (after) transaction.set(document, after);
      else transaction.delete(document);
      return after;
    });
  }

  #document(customerId: string) {
    return doc(this.#database, 'suppressions', customerId);
  }
}

function toEntry(snapshot: DocumentSnapshot): Entry {
  const data = snapshot.data();
  if (!data) return undefined;
  const fields = Object.entries(data).map(([name, value]: [string, unknown]) => [
    name,
    value instanceof Timestamp ? value.toDate() : value,
  ]);
  return readEntry(Object.fromEntries(fields) as Record<string, unknown>);
}
