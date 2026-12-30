import {
  Bytes,
  collection,
  doc,
  getDocFromServer,
  getDocsFromServer,
  limit,
  query,
  type DocumentSnapshot,
  type Firestore,
  type Timestamp,
  type Transaction,
} from 'firebase/firestore';
import { MAX_PICTURES, type TemplatePicture } from '../modules/templates/pictures.ts';
import type {
  Template,
  TemplateStore,
  TemplateWithPictures,
} from '../modules/templates/templates.ts';
import { saveTogether } from './firebase-transaction.ts';

const NUMBERS = Array.from({ length: MAX_PICTURES }, (_, index) => index + 1);

/**
 * `templates/{id}` holds one template, and `templates/{id}/pictures/{1..3}` its pictures, so that
 * the list does not read them. Saving uses transactions, because without a connection they fail,
 * while setDoc() would wait without an end.
 */
export class FirebaseTemplates implements TemplateStore {
  readonly #database: Firestore;

  constructor(database: Firestore) {
    this.#database = database;
  }

  add(template: Template, pictures: TemplatePicture[]): Promise<void> {
    return saveTogether(this.#database, (transaction) => {
      setTemplate(this.#database, transaction, template, pictures);
      return Promise.resolve();
    });
  }

  async get(id: string): Promise<Template | undefined> {
    const entry = await getDocFromServer(this.#template(id));
    return entry.exists() ? toTemplate(entry) : undefined;
  }

  /** A transaction, so that it never mixes the text of one save with the pictures of another. */
  getWithPictures(id: string): Promise<TemplateWithPictures | undefined> {
    return saveTogether(this.#database, async (transaction) => {
      const entry = await transaction.get(this.#template(id));
      if (!entry.exists()) return undefined;
      const pictures = await Promise.all(
        NUMBERS.map((number) => transaction.get(this.#picture(id, number))),
      );
      return {
        template: toTemplate(entry),
        pictures: pictures.filter((picture) => picture.exists()).map(toPicture),
      };
    });
  }

  async list(): Promise<Template[]> {
    const { docs } = await getDocsFromServer(collection(this.#database, 'templates'));
    return docs.map(toTemplate);
  }

  async hasAny(): Promise<boolean> {
    const one = query(collection(this.#database, 'templates'), limit(1));
    return (await getDocsFromServer(one)).docs.length > 0;
  }

  replace(template: Template, pictures: TemplatePicture[]): Promise<boolean> {
    return saveTogether(this.#database, async (transaction) => {
      if (!(await transaction.get(this.#template(template.id))).exists()) return false;
      setTemplate(this.#database, transaction, template, pictures);
      return true;
    });
  }

  remove(id: string): Promise<void> {
    return saveTogether(this.#database, (transaction) => {
      transaction.delete(this.#template(id));
      setPictures(this.#database, transaction, 'templates', id, []);
      return Promise.resolve();
    });
  }

  #template(id: string) {
    return templateAt(this.#database, id);
  }

  #picture(id: string, number: number) {
    return pictureAt(this.#database, 'templates', id, number);
  }
}

/** What has pictures. A campaign and a test email have their own copies. */
type PictureOwner = 'templates' | 'campaigns' | 'testEmails';

const templateAt = (database: Firestore, id: string) => doc(database, 'templates', id);
const pictureAt = (database: Firestore, owner: PictureOwner, id: string, number: number) =>
  doc(database, owner, id, 'pictures', String(number));

/** Saves pictures in their order as a part of a larger step. */
export function addPictures(
  database: Firestore,
  transaction: Transaction,
  owner: PictureOwner,
  id: string,
  pictures: TemplatePicture[],
): void {
  pictures.forEach((picture, index) => {
    transaction.set(pictureAt(database, owner, id, index + 1), {
      ...picture,
      data: Bytes.fromUint8Array(picture.data),
    });
  });
}

/** Also deletes those that are not in the list. Deleting one that is not there is fine. */
export function setPictures(
  database: Firestore,
  transaction: Transaction,
  owner: Exclude<PictureOwner, 'testEmails'>,
  id: string,
  pictures: TemplatePicture[],
): void {
  addPictures(database, transaction, owner, id, pictures);
  for (const number of NUMBERS.slice(pictures.length)) {
    transaction.delete(pictureAt(database, owner, id, number));
  }
}

/** Saves a template as a part of a larger step. Also deletes the pictures that are not in the list. */
export function setTemplate(
  database: Firestore,
  transaction: Transaction,
  { id, ...fields }: Template,
  pictures: TemplatePicture[],
): void {
  transaction.set(templateAt(database, id), fields);
  setPictures(database, transaction, 'templates', id, pictures);
}

function toTemplate(entry: DocumentSnapshot): Template {
  const { updatedAt, ...content } = entry.data() as Omit<Template, 'id' | 'updatedAt'> & {
    updatedAt: Timestamp;
  };
  return { ...content, id: entry.id, updatedAt: updatedAt.toDate() };
}

function toPicture(entry: DocumentSnapshot): TemplatePicture {
  const { data, ...fields } = entry.data() as Omit<TemplatePicture, 'data'> & { data: Bytes };
  return { ...fields, data: data.toUint8Array() };
}
