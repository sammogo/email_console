import {
  arrayRemove,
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
  serverTimestamp,
  startAfter,
  startAt,
  where,
  type DocumentSnapshot,
  type Firestore,
  type Timestamp,
  type Transaction,
} from 'firebase/firestore';
import {
  searchText,
  type Customer,
  type CustomerStore,
  type EditedCustomer,
  type EditStatus,
  type InGroupStatus,
  type ManyInGroupStatus,
  type SearchField,
  type TypedCustomer,
} from '../modules/contacts/customers.ts';
import {
  decideImport,
  RECORDS_PER_STEP,
  type ImportItem,
  type ImportResult,
  type ImportStore,
  type SavedItem,
} from '../modules/contacts/import-customers.ts';
import { carryOver, type CustomerKey, type Entry } from '../modules/suppression/do-not-send.ts';
import { inSteps } from '../shared/in-steps.ts';
import { toEntry } from './firebase-suppressions.ts';
import { saveTogether } from './firebase-transaction.ts';

/** The saved fields that hold a name or address in the form of searchText(). */
const SEARCHED = { firstName: 'firstNameLower', lastName: 'lastNameLower', email: 'email' };
/** Comes after every other character. */
const LAST_CHARACTER = '\u{10ffff}';
/** Firestore allows no more values in one "in" query. */
const IDS_PER_QUERY = 30;

/**
 * `customers/{id}` holds a customer, and `unsubscribeLinks/{code}` the IDs of all addresses she has
 * had. `movedAddresses/{id}` holds the link code of the customer who moved away from an address. It
 * is never deleted, and counts only while no customer has the address. `erasures/{code}` asks the
 * cloud job to erase a deleted customer from the campaigns.
 */
export class FirebaseCustomers implements CustomerStore, ImportStore {
  readonly #database: Firestore;

  constructor(database: Firestore) {
    this.#database = database;
  }

  add(customer: Customer): Promise<boolean> {
    // Unlike a normal write, a transaction fails without a connection instead of waiting for one.
    return runTransaction(this.#database, async (transaction) => {
      const current = await transaction.get(doc(this.#database, 'customers', customer.id));
      // Firestore runs this again when the answer to the first run was lost. She then has her own
      // link code already, which means that she was saved.
      if (current.exists()) return isCurrent(current, customer);
      this.#create(transaction, customer);
      return true;
    });
  }

  #create(transaction: Transaction, { id, ...fields }: Customer): void {
    transaction.set(doc(this.#database, 'customers', id), { ...fields, ...searchFields(fields) });
    transaction.set(doc(this.#database, 'unsubscribeLinks', fields.linkCode), {
      customerIds: [id],
    });
  }

  async saveImport(items: ImportItem[]): Promise<ImportResult[]> {
    /** The customers that an earlier run changed. It was saved if its answer was only lost. */
    const updated = new Set<string>();
    const step = await saveTogether(this.#database, async (transaction) => {
      /** Firestore also counts a record that was only read, because it checks it when saving. */
      const records = new Set<string>();
      const read: Read = (name, id) => {
        records.add(`${name}/${id}`);
        return transaction.get(doc(this.#database, name, id));
      };
      // A transaction must read everything before its first change.
      const changes = await Promise.all(
        items.map(async (item) => decideImport(item, await readItem(read, item))),
      );
      for (const { add } of changes) if (add) records.add(`unsubscribeLinks/${add.linkCode}`);
      if (records.size > RECORDS_PER_STEP && items.length > 1) throw new StepTooLarge();

      // Two items can block the same address, when she has had both.
      const blocks = new Map(
        changes.flatMap((change) => change.blocks.map(({ id, entry }) => [id, entry] as const)),
      );
      for (const [id, entry] of blocks) {
        transaction.set(doc(this.#database, 'suppressions', id), entry);
      }
      return items.map((item, index) => {
        const { result, add, update } = changes[index]!;
        if (add) this.#create(transaction, add);
        if (update) {
          const { firstName, lastName, neutralGreeting } = update;
          transaction.update(doc(this.#database, 'customers', item.id), {
            firstName,
            lastName,
            ...searchFields(update),
            ...(neutralGreeting && { neutralGreeting }),
          });
        }
        if (result === 'updated') updated.add(item.id);
        return result === 'unchanged' && updated.has(item.id) ? 'updated' : result;
      });
    }).catch((error: unknown) => {
      if (error instanceof StepTooLarge) return undefined;
      throw error;
    });
    // This happens only when many customers in one step have had several addresses.
    return step ?? this.saveImport(items.slice(0, Math.ceil(items.length / 2)));
  }

  async get(id: string): Promise<Customer | undefined> {
    const entry = await getDocFromServer(doc(this.#database, 'customers', id));
    return entry.exists() ? toCustomer(entry) : undefined;
  }

  async getMany(ids: string[]): Promise<Customer[]> {
    const found: Customer[] = [];
    // Reading each of them alone would cost twice as many reads, because the rules also read the
    // approved address for every request. The steps run one after another, so that the order of the
    // result is the order of reading.
    for (const step of inSteps([...new Set(ids)], IDS_PER_QUERY)) {
      const matches = query(
        collection(this.#database, 'customers'),
        where(documentId(), 'in', step),
      );
      found.push(...(await getDocsFromServer(matches)).docs.map(toCustomer));
    }
    return found;
  }

  async listAll(): Promise<Customer[]> {
    return (await getDocsFromServer(collection(this.#database, 'customers'))).docs.map(toCustomer);
  }

  async listInGroups(groupIds: string[]): Promise<Customer[]> {
    const members = query(
      collection(this.#database, 'customers'),
      where('groupIds', 'array-contains-any', groupIds),
    );
    return (await getDocsFromServer(members)).docs.map(toCustomer);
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
      transaction.set(doc(this.#database, 'movedAddresses', before.id), {
        linkCode: before.linkCode,
      });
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
      const request = doc(this.#database, 'erasures', customer.linkCode);
      // It can only exist when she was deleted before and came back with the same code. The rules
      // never let the panel change it.
      const isKnown = (await transaction.get(request)).exists();
      transaction.delete(entry);
      if (!isKnown) {
        transaction.set(request, {
          customerId: customer.id,
          requestedAt: serverTimestamp(),
          done: false,
        });
      }
      return true;
    });
  }

  async hasOpenErasures(): Promise<boolean> {
    const open = query(
      collection(this.#database, 'erasures'),
      where('done', '==', false),
      atMost(1),
    );
    return !(await getDocsFromServer(open)).empty;
  }

  async withLinkCode(linkCode: string): Promise<Customer | undefined> {
    const matches = query(
      collection(this.#database, 'customers'),
      where('linkCode', '==', linkCode),
      atMost(1),
    );
    return (await getDocsFromServer(matches)).docs.map(toCustomer)[0];
  }

  async countInGroup(groupId: string): Promise<number> {
    return (await getCountFromServer(this.#inGroup(groupId))).data().count;
  }

  async listInGroup(groupId: string, limit: number, after?: Customer): Promise<Customer[]> {
    const page = query(
      this.#inGroup(groupId),
      // Any other order needs an index that must first be added to the database.
      orderBy(documentId()),
      ...(after ? [startAfter(after.id)] : []),
      atMost(limit),
    );
    return (await getDocsFromServer(page)).docs.map(toCustomer);
  }

  setInGroup(customer: CustomerKey, groupId: string, isMember: boolean): Promise<InGroupStatus> {
    return saveTogether(this.#database, async (transaction) => {
      const entry = doc(this.#database, 'customers', customer.id);
      if (!isCurrent(await transaction.get(entry), customer)) return 'changed-elsewhere';
      if (isMember) {
        const group = await transaction.get(doc(this.#database, 'groups', groupId));
        if (!group.exists()) return 'group-missing';
      }
      transaction.update(entry, {
        groupIds: isMember ? arrayUnion(groupId) : arrayRemove(groupId),
      });
      return 'saved';
    });
  }

  setManyInGroup(
    customers: CustomerKey[],
    groupId: string,
    isMember: boolean,
  ): Promise<ManyInGroupStatus[] | 'group-missing'> {
    /** The customers that an earlier run changed. It was saved if its answer was only lost. */
    const changed = new Set<string>();
    return saveTogether(this.#database, async (transaction) => {
      const read: Read = (name, id) => transaction.get(doc(this.#database, name, id));
      if (!(await read('groups', groupId)).exists()) return 'group-missing';
      // A transaction must read everything before its first change.
      const entries = await Promise.all(customers.map(({ id }) => read('customers', id)));
      return customers.map((customer, index) => {
        const entry = entries[index]!;
        if (!isCurrent(entry, customer)) return 'missing';
        const isAlready = (toCustomer(entry).groupIds ?? []).includes(groupId) === isMember;
        if (isAlready) return changed.has(customer.id) ? 'changed' : 'unchanged';
        transaction.update(doc(this.#database, 'customers', customer.id), {
          groupIds: isMember ? arrayUnion(groupId) : arrayRemove(groupId),
        });
        changed.add(customer.id);
        return 'changed';
      });
    });
  }

  async emptyGroup(groupId: string, limit: number): Promise<number> {
    const { docs } = await getDocsFromServer(query(this.#inGroup(groupId), atMost(limit)));
    if (docs.length === 0) return 0;
    // When one of them was deleted or got another address meanwhile, the whole step fails. Deleting
    // the group again then finds her at her new address.
    await saveTogether(this.#database, (transaction) => {
      for (const { ref } of docs) transaction.update(ref, { groupIds: arrayRemove(groupId) });
      return Promise.resolve();
    });
    return docs.length;
  }

  #inGroup(groupId: string) {
    return query(
      collection(this.#database, 'customers'),
      where('groupIds', 'array-contains', groupId),
    );
  }

  changeEntries(
    customer: CustomerKey,
    change: (entry: Entry) => Entry,
  ): Promise<Entry | 'changed-elsewhere'> {
    return saveTogether(this.#database, async (transaction) => {
      const read: Read = (name, id) => transaction.get(doc(this.#database, name, id));
      // Firestore starts again when this record changes before everything is saved.
      if (!isCurrent(await read('customers', customer.id), customer)) return 'changed-elsewhere';
      const entries = await readEntries(read, customer.id, customer.linkCode);
      const changed = entries.map(({ id, entry }) => {
        const after = change(entry);
        if (after && after !== entry && after !== 'damaged') {
          transaction.set(doc(this.#database, 'suppressions', id), after);
        }
        return after;
      });
      return changed[0];
    });
  }
}

type Read = (name: string, id: string) => Promise<DocumentSnapshot>;

/** Stops a transaction that would save too much in one step. */
class StepTooLarge extends Error {}

/** Reads the entries of an address and of all others that its customer has had. It comes first. */
async function readEntries(read: Read, id: string, linkCode: string | undefined) {
  const link = linkCode === undefined ? undefined : await read('unsubscribeLinks', linkCode);
  const { customerIds = [] } = (link?.data() ?? {}) as { customerIds?: string[] };
  return Promise.all(
    [...new Set([id, ...customerIds])].map(async (one) => ({
      id: one,
      entry: toEntry(await read('suppressions', one)),
    })),
  );
}

/** Reads only what the item needs, because the number of free reads is limited. */
async function readItem(read: Read, { id, unsubscribedAt }: ImportItem): Promise<SavedItem> {
  const current = await read('customers', id);
  const customer = current.exists() ? toCustomer(current) : undefined;
  const moved = customer ? undefined : (await read('movedAddresses', id)).data();
  const { linkCode } = (customer ?? moved ?? {}) as Partial<CustomerKey>;
  return {
    customer,
    moved: moved !== undefined,
    entries: unsubscribedAt ? await readEntries(read, id, linkCode) : [],
  };
}

/** False when she was deleted or moved, even if another customer has her old address by now. */
const isCurrent = (entry: DocumentSnapshot, { linkCode }: CustomerKey) =>
  entry.exists() && toCustomer(entry).linkCode === linkCode;

const searchFields = ({ firstName, lastName }: Pick<TypedCustomer, 'firstName' | 'lastName'>) => ({
  [SEARCHED.firstName]: searchText(firstName),
  [SEARCHED.lastName]: searchText(lastName),
});

function toCustomer(entry: DocumentSnapshot): Customer {
  const { email, firstName, lastName, linkCode, createdAt, groupIds, neutralGreeting } =
    entry.data() as Omit<Customer, 'id' | 'createdAt'> & { createdAt: Timestamp };
  return {
    id: entry.id,
    email,
    firstName,
    lastName,
    linkCode,
    createdAt: createdAt.toDate(),
    ...(groupIds && { groupIds }),
    ...(neutralGreeting && { neutralGreeting }),
  };
}
