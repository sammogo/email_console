import {
  collection,
  doc,
  getDocFromServer,
  getDocsFromServer,
  type DocumentSnapshot,
  type Firestore,
} from 'firebase/firestore';
import {
  nameKey,
  type Group,
  type GroupStore,
  type RenameStatus,
} from '../modules/groups/groups.ts';
import { saveTogether } from './firebase-transaction.ts';
import { sha256 } from './web-crypto.ts';

/**
 * `groups/{id}` holds the name of a group, and `groupNames/{hash of the name}` which group uses it.
 * A transaction cannot search for a name, but it notices when two devices save the same document.
 * So the second entry prevents two groups with one name.
 */
export class FirebaseGroups implements GroupStore {
  readonly #database: Firestore;

  constructor(database: Firestore) {
    this.#database = database;
  }

  add({ id, name }: Group): Promise<boolean> {
    return saveTogether(this.#database, async (transaction) => {
      const nameEntry = await this.#nameEntry(name);
      const taken = await transaction.get(nameEntry);
      // Firestore runs this again when the answer to the first run was lost. The name then already
      // belongs to this same group, which means that it was saved.
      if (taken.exists()) return taken.data()['groupId'] === id;
      transaction.set(nameEntry, { groupId: id });
      transaction.set(this.#group(id), { name });
      return true;
    });
  }

  async get(id: string): Promise<Group | undefined> {
    const entry = await getDocFromServer(this.#group(id));
    return entry.exists() ? toGroup(entry) : undefined;
  }

  async list(): Promise<Group[]> {
    return (await getDocsFromServer(collection(this.#database, 'groups'))).docs.map(toGroup);
  }

  rename({ id, name }: Group): Promise<RenameStatus> {
    return saveTogether(this.#database, async (transaction) => {
      const current = await transaction.get(this.#group(id));
      if (!current.exists()) return 'missing';
      const oldName = toGroup(current).name;
      if (nameKey(oldName) !== nameKey(name)) {
        const nameEntry = await this.#nameEntry(name);
        if ((await transaction.get(nameEntry)).exists()) return 'taken';
        transaction.delete(await this.#nameEntry(oldName));
        transaction.set(nameEntry, { groupId: id });
      }
      transaction.set(this.#group(id), { name });
      return 'saved';
    });
  }

  remove(id: string): Promise<void> {
    return saveTogether(this.#database, async (transaction) => {
      const current = await transaction.get(this.#group(id));
      if (!current.exists()) return;
      transaction.delete(await this.#nameEntry(toGroup(current).name));
      transaction.delete(this.#group(id));
    });
  }

  #group(id: string) {
    return doc(this.#database, 'groups', id);
  }

  async #nameEntry(name: string) {
    return doc(this.#database, 'groupNames', await sha256(nameKey(name)));
  }
}

const toGroup = (entry: DocumentSnapshot): Group => ({
  id: entry.id,
  name: (entry.data() as { name: string }).name,
});
