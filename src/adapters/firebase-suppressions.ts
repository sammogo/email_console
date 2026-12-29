import {
  collection,
  doc,
  getDocFromServer,
  getDocsFromServer,
  Timestamp,
  type DocumentReference,
  type DocumentSnapshot,
  type Firestore,
  type Transaction,
} from 'firebase/firestore';
import {
  readEntry,
  type Entry,
  type SuppressionStore,
} from '../modules/suppression/do-not-send.ts';
import { saveTogether } from './firebase-transaction.ts';

/** `suppressions/{customerId}` holds why an address is blocked. */
export class FirebaseSuppressions implements SuppressionStore {
  readonly #database: Firestore;

  constructor(database: Firestore) {
    this.#database = database;
  }

  async get(customerId: string): Promise<Entry> {
    return toEntry(await getDocFromServer(this.#document(customerId)));
  }

  async list(): Promise<ReadonlyMap<string, Entry>> {
    const { docs } = await getDocsFromServer(collection(this.#database, 'suppressions'));
    return new Map(docs.map((entry) => [entry.id, toEntry(entry)]));
  }

  update(customerId: string, change: (entry: Entry) => Entry): Promise<Entry> {
    return saveTogether(this.#database, (transaction) =>
      changeDocument(transaction, this.#document(customerId), change),
    );
  }

  #document(customerId: string) {
    return doc(this.#database, 'suppressions', customerId);
  }
}

/** Changes a do-not-send entry as a part of a transaction. */
async function changeDocument(
  transaction: Transaction,
  document: DocumentReference,
  change: (entry: Entry) => Entry,
): Promise<Entry> {
  const before = toEntry(await transaction.get(document));
  const after = change(before);
  if (after === before || after === 'damaged') return after;
  if (after) transaction.set(document, after);
  else transaction.delete(document);
  return after;
}

export function toEntry(snapshot: DocumentSnapshot): Entry {
  const data = snapshot.data();
  if (!data) return undefined;
  const fields = Object.entries(data).map(([name, value]: [string, unknown]) => [
    name,
    value instanceof Timestamp ? value.toDate() : value,
  ]);
  return readEntry(Object.fromEntries(fields) as Record<string, unknown>);
}
