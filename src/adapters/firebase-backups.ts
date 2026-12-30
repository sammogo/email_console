import {
  Bytes,
  collection,
  doc,
  documentId,
  getCountFromServer,
  getDocFromServer,
  getDocsFromServer,
  limit as atMost,
  orderBy as inOrderOf,
  query,
  serverTimestamp,
  startAfter,
  Timestamp,
  type Firestore,
} from 'firebase/firestore';
import type {
  PageQuery,
  RestoreStep,
  RestoreStore,
  SavedRecord,
} from '../modules/backup/backup.ts';
import { saveTogether } from './firebase-transaction.ts';

/** Reads whole collections for a backup, as they are saved, and saves single records of one. */
export class FirebaseBackups implements RestoreStore {
  readonly #database: Firestore;

  constructor(database: Firestore) {
    this.#database = database;
  }

  async count(path: string): Promise<number> {
    return (await getCountFromServer(collection(this.#database, path))).data().count;
  }

  async readPage({ collection: path, limit, orderBy, after }: PageQuery): Promise<SavedRecord[]> {
    const all = collection(this.#database, path);
    const page = query(
      all,
      ...(orderBy ? [inOrderOf(orderBy)] : []),
      // Two records can have the same value in that field.
      inOrderOf(documentId()),
      ...(after ? [startAfter(...(orderBy ? [after.data[orderBy]] : []), idOf(after))] : []),
      atMost(limit),
    );
    const { docs } = await getDocsFromServer(page).catch(async (error: unknown) => {
      // Only counting reliably reports that the free limit is used up. Then this fails with that.
      await getCountFromServer(query(all, atMost(1)));
      throw error;
    });
    return docs.map((entry) => ({ path: entry.ref.path, data: toFields(entry.data()) }));
  }

  async read(path: string): Promise<SavedRecord | undefined> {
    const data = (await getDocFromServer(doc(this.#database, path))).data();
    return data && { path, data: toFields(data) };
  }

  change<T>(work: (step: RestoreStep) => Promise<T>): Promise<T> {
    // Without a connection a transaction fails, while setDoc() would wait without an end.
    return saveTogether(this.#database, (transaction) =>
      work({
        read: async (path) => {
          const data = (await transaction.get(doc(this.#database, path))).data();
          return data && toFields(data);
        },
        save: (path, data) => void transaction.set(doc(this.#database, path), withBytes(data)),
        saveWithTime: (path, data, field) => {
          transaction.set(doc(this.#database, path), { ...data, [field]: serverTimestamp() });
        },
        remove: (path) => void transaction.delete(doc(this.#database, path)),
      }),
    );
  }
}

const idOf = ({ path }: SavedRecord): string => path.slice(path.lastIndexOf('/') + 1);

/** Only pictures have bytes, and never inside of another field. */
const withBytes = (data: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(data).map(([name, value]) => [
      name,
      value instanceof Uint8Array ? Bytes.fromUint8Array(value) : value,
    ]),
  );

const toFields = (data: object): Record<string, unknown> =>
  Object.fromEntries(Object.entries(data).map(([name, value]) => [name, toValue(value)]));

function toValue(value: unknown): unknown {
  // A Date holds whole milliseconds, as in the rest of the app.
  if (value instanceof Timestamp) return value.toDate();
  if (value instanceof Bytes) return value.toUint8Array();
  if (Array.isArray(value)) return value.map(toValue);
  return typeof value === 'object' && value !== null ? toFields(value) : value;
}
