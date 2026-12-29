import {
  collection,
  doc,
  getDocFromServer,
  getDocsFromServer,
  type DocumentSnapshot,
  type Firestore,
  type Timestamp,
} from 'firebase/firestore';
import type { Template, TemplateStore } from '../modules/templates/templates.ts';
import { saveTogether } from './firebase-transaction.ts';

/**
 * `templates/{id}` holds one template. Saving uses transactions, because without a connection they
 * fail, while setDoc() would wait without an end.
 */
export class FirebaseTemplates implements TemplateStore {
  readonly #database: Firestore;

  constructor(database: Firestore) {
    this.#database = database;
  }

  add({ id, ...fields }: Template): Promise<void> {
    return saveTogether(this.#database, (transaction) => {
      transaction.set(this.#template(id), fields);
      return Promise.resolve();
    });
  }

  async get(id: string): Promise<Template | undefined> {
    const entry = await getDocFromServer(this.#template(id));
    return entry.exists() ? toTemplate(entry) : undefined;
  }

  async list(): Promise<Template[]> {
    const { docs } = await getDocsFromServer(collection(this.#database, 'templates'));
    return docs.map(toTemplate);
  }

  replace({ id, ...fields }: Template): Promise<boolean> {
    return saveTogether(this.#database, async (transaction) => {
      if (!(await transaction.get(this.#template(id))).exists()) return false;
      transaction.set(this.#template(id), fields);
      return true;
    });
  }

  remove(id: string): Promise<void> {
    return saveTogether(this.#database, (transaction) => {
      transaction.delete(this.#template(id));
      return Promise.resolve();
    });
  }

  #template(id: string) {
    return doc(this.#database, 'templates', id);
  }
}

function toTemplate(entry: DocumentSnapshot): Template {
  const { updatedAt, ...content } = entry.data() as Omit<Template, 'id' | 'updatedAt'> & {
    updatedAt: Timestamp;
  };
  return { ...content, id: entry.id, updatedAt: updatedAt.toDate() };
}
