import {
  arrayUnion,
  collection,
  doc,
  documentId,
  endAt,
  getCountFromServer,
  getDocFromServer,
  getDocsFromServer,
  limit as atMost,
  orderBy,
  query,
  runTransaction,
  startAfter,
  startAt,
  where,
  type DocumentSnapshot,
  type Firestore,
  type Timestamp,
} from 'firebase/firestore';
import {
  searchText,
  type Customer,
  type CustomerStore,
  type EditedCustomer,
  type EditStatus,
  type SearchField,
  type TypedCustomer,
} from '../modules/contacts/customers.ts';
import { carryOver, type CustomerKey, type Entry } from '../modules/suppression/do-not-send.ts';
import { changeDocument, toEntry } from './firebase-suppressions.ts';
import { saveTogether } from './firebase-transaction.ts';

/** The saved fields that hold a name or address in the form of searchText(). */
const SEARCHED = { firstName: 'firstNameLower', lastName: 'lastNameLower', email: 'email' };
/** Comes after every other character. */
const LAST_CHARACTER = '\u{10ffff}';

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
      transaction.set(entry, { ...fields, ...searchFields(fields) });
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

  async startingWith(field: SearchField, text: string, limit: number): Promise<Customer[]> {
    const matches = query(
      collection(this.#database, 'customers'),
      orderBy(SEARCHED[field]),
      startAt(text),
      endAt(text + LAST_CHARACTER),
      atMost(limit),
    );
    return (await getDocsFromServer(matches)).docs.map(toCustomer);
  }

  edit(before: Customer, { id, ...typed }: EditedCustomer): Promise<EditStatus> {
    const fields = { ...typed, ...searchFields(typed) };
    const oldEntry = doc(this.#database, 'customers', before.id);
    const newEntry = doc(this.#database, 'customers', id);
    const newBlock = doc(this.#database, 'suppressions', id);
    return saveTogether(this.#database, async (transaction) => {
      const target = await transaction.get(newEntry);
      if (target.exists()) {
        // With her link code it is she herself: only the names change, or she already moved here
        // when the answer to an earlier try was lost.
        if (!isCurrent(target, before)) return 'exists';
        transaction.update(newEntry, fields);
        return 'saved';
      }
      const old = await transaction.get(oldEntry);
      if (!isCurrent(old, before)) return 'missing';
      const reasons = carryOver(
        toEntry(await transaction.get(doc(this.#database, 'suppressions', before.id))),
        toEntry(await transaction.get(newBlock)),
      );
      if (reasons === 'damaged') return 'damaged-entry';

      if (reasons) transaction.set(newBlock, reasons);
      // Copying everything also keeps what other tickets save with a customer, such as groups.
      transaction.set(newEntry, { ...old.data(), ...fields });
      transaction.delete(oldEntry);
      transaction.set(
        doc(this.#database, 'unsubscribeLinks', before.linkCode),
        { customerIds: arrayUnion(before.id, id) },
        { merge: true },
      );
      return 'saved';
    });
  }

  remove(customer: CustomerKey): Promise<boolean> {
    return saveTogether(this.#database, async (transaction) => {
      const entry = doc(this.#database, 'customers', customer.id);
      if (!isCurrent(await transaction.get(entry), customer)) return false;
      transaction.delete(entry);
      return true;
    });
  }

  async withLinkCode(linkCode: string): Promise<Customer | undefined> {
    const matches = query(
      collection(this.#database, 'customers'),
      where('linkCode', '==', linkCode),
      atMost(1),
    );
    return (await getDocsFromServer(matches)).docs.map(toCustomer)[0];
  }

  changeEntry(
    customer: CustomerKey,
    change: (entry: Entry) => Entry,
  ): Promise<Entry | 'changed-elsewhere'> {
    return saveTogether(this.#database, async (transaction) => {
      // Firestore starts again when this record changes before everything is saved.
      const current = await transaction.get(doc(this.#database, 'customers', customer.id));
      if (!isCurrent(current, customer)) return 'changed-elsewhere';
      const document = doc(this.#database, 'suppressions', customer.id);
      return changeDocument(transaction, document, change);
    });
  }
}

/** False when she was deleted or moved, even if another customer has her old address by now. */
const isCurrent = (entry: DocumentSnapshot, { linkCode }: CustomerKey) =>
  entry.exists() && toCustomer(entry).linkCode === linkCode;

const searchFields = ({ firstName, lastName }: Pick<TypedCustomer, 'firstName' | 'lastName'>) => ({
  [SEARCHED.firstName]: searchText(firstName),
  [SEARCHED.lastName]: searchText(lastName),
});

function toCustomer(entry: DocumentSnapshot): Customer {
  const { email, firstName, lastName, linkCode, createdAt } = entry.data() as Omit<
    Customer,
    'id' | 'createdAt'
  > & { createdAt: Timestamp };
  return { id: entry.id, email, firstName, lastName, linkCode, createdAt: createdAt.toDate() };
}
