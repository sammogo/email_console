import {
  collection,
  doc,
  getDocFromServer,
  getDocsFromServer,
  Timestamp,
  type Firestore,
} from 'firebase/firestore';
import { readSender, type Sender, type SenderStore } from '../modules/sending/sending-account.ts';
import { saveTogether } from './firebase-transaction.ts';

/**
 * `senders/{id}` holds a connected account, and only the cloud job writes it. `settings/sender`
 * holds the choice in one field, so there can never be two chosen accounts.
 */
export class FirebaseSenders implements SenderStore {
  readonly #database: Firestore;

  constructor(database: Firestore) {
    this.#database = database;
  }

  async list(): Promise<Sender[]> {
    const { docs } = await getDocsFromServer(collection(this.#database, 'senders'));
    return docs.map((entry) => {
      const data = entry.data();
      const lastRunAt: unknown = data['lastRunAt'];
      return readSender(entry.id, {
        ...data,
        lastRunAt: lastRunAt instanceof Timestamp ? lastRunAt.toDate() : undefined,
      });
    });
  }

  async chosenId(): Promise<string | undefined> {
    const id: unknown = (await getDocFromServer(this.#choice())).data()?.['senderId'];
    return typeof id === 'string' ? id : undefined;
  }

  choose(senderId: string): Promise<void> {
    // Without a connection a transaction fails, while setDoc() would wait without an end.
    return saveTogether(this.#database, (transaction) => {
      transaction.set(this.#choice(), { senderId });
      return Promise.resolve();
    });
  }

  #choice() {
    return doc(this.#database, 'settings', 'sender');
  }
}
