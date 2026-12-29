import { doc, getDoc, serverTimestamp, setDoc, type Firestore } from 'firebase/firestore/lite';
import type { LinkRequests } from '../modules/suppression/link-requests.ts';
import { problemOf } from './firebase-problem.ts';

/** `unsubscribes/{code}` holds the request of a customer. The rules allow saving it only once. */
export class FirebaseLinkRequests implements LinkRequests {
  readonly #connect: () => Promise<Firestore>;
  #database: Firestore | undefined;

  constructor(connect: () => Promise<Firestore>) {
    this.#connect = connect;
  }

  async exists(code: string): Promise<boolean> {
    return (await getDoc(await this.#document(code))).exists();
  }

  async save(code: string): Promise<boolean> {
    const document = await this.#document(code);
    try {
      // This version of Firestore fails without a connection instead of waiting for one.
      await setDoc(document, { at: serverTimestamp(), applied: false });
      return true;
    } catch (error) {
      if (problemOf(error) === 'no-permission') return false;
      throw error;
    }
  }

  async #document(code: string) {
    // Only a finished connection is kept, so the next try does not wait for one that hangs.
    this.#database ??= await this.#connect();
    return doc(this.#database, 'unsubscribes', code);
  }
}
