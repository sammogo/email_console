import {
  collection,
  doc,
  documentId,
  getCountFromServer,
  getDocFromServer,
  getDocsFromServer,
  limit as atMost,
  orderBy,
  query,
  runTransaction,
  startAfter,
  type DocumentSnapshot,
  type Firestore,
  type Timestamp,
} from 'firebase/firestore';
import type { Customer, CustomerStore } from '../modules/contacts/customers.ts';

/** `customers/{id}` holds a customer, and `unsubscribeLinks/{code}` whom a link belongs to. */
export class FirebaseCustomers implements CustomerStore {
  readonly #database: Firestore;

  constructor(database: Firestore) {
    this.#database = database;
  }

  add({ id, ...fields }: Customer): Promise<boolean> {
    // Unlike a normal write, a transaction fails without a connection instead of waiting for one.
    return runTransaction(this.#database, async (transaction) => {
      const entry = doc(this.#database, 'customers', id);
      if ((await transaction.get(entry)).exists()) return false;
      transaction.set(entry, fields);
      transaction.set(doc(this.#database, 'unsubscribeLinks', fields.linkCode), {
        customerIds: [id],
      });
      return true;
    });
  }

  async get(id: string): Promise<Customer | undefined> {
    const entry = await getDocFromServer(doc(this.#database, 'customers', id));
    return entry.exists() ? toCustomer(entry) : undefined;
  }

  async count(): Promise<number> {
    return (await getCountFromServer(collection(this.#database, 'customers'))).data().count;
  }

  async list(limit: number, after?: Customer): Promise<Customer[]> {
    const page = query(
      collection(this.#database, 'customers'),
      orderBy('createdAt', 'desc'),
      // Imported customers can have the same time, so the ID decides between them.
      orderBy(documentId(), 'desc'),
      ...(after ? [startAfter(after.createdAt, after.id)] : []),
      atMost(limit),
    );
    return (await getDocsFromServer(page)).docs.map(toCustomer);
  }
}

function toCustomer(entry: DocumentSnapshot): Customer {
  const data = entry.data() as Omit<Customer, 'id' | 'createdAt'> & { createdAt: Timestamp };
  return { ...data, id: entry.id, createdAt: data.createdAt.toDate() };
}
