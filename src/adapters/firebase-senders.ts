import {
  collection,
  doc,
  getDocFromServer,
  getDocsFromServer,
  Timestamp,
  type DocumentData,
  type DocumentSnapshot,
  type Firestore,
} from 'firebase/firestore';
import { readSender, type Sender, type SenderStore } from '../modules/sending/sending-account.ts';
import type { StopWatching, Watcher } from '../shared/watcher.ts';
import { saveTogether } from './firebase-transaction.ts';
import { watchEntry } from './firebase-watch.ts';

const toDate = (value: unknown) => (value instanceof Timestamp ? value.toDate() : undefined);

function toSender(id: string, data: DocumentData): Sender {
  const limit = data['limitReached'] as { until?: unknown } | null | undefined;
  return readSender(id, {
    ...data,
    lastRunAt: toDate(data['lastRunAt']),
    limitReached: { ...limit, until: toDate(limit?.until) },
  });
}

function toKnownSender(id: string, entry: DocumentSnapshot): Sender | undefined {
  const data = entry.data();
  return data && toSender(id, data);
}

function toChosenId(entry: DocumentSnapshot): string | undefined {
  const id: unknown = entry.data()?.['senderId'];
  return typeof id === 'string' ? id : undefined;
}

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
    return docs.map((entry) => toSender(entry.id, entry.data()));
  }

  async chosenId(): Promise<string | undefined> {
    return toChosenId(await getDocFromServer(this.#choice()));
  }

  async get(id: string): Promise<Sender | undefined> {
    return toKnownSender(id, await getDocFromServer(this.#sender(id)));
  }

  watchChosenId(watcher: Watcher<string | undefined>): StopWatching {
    return watchEntry(this.#choice(), watcher, toChosenId);
  }

  watchSender(id: string, watcher: Watcher<Sender | undefined>): StopWatching {
    return watchEntry(this.#sender(id), watcher, (entry) => toKnownSender(id, entry));
  }

  choose(senderId: string): Promise<void> {
    // Without a connection a transaction fails, while setDoc() would wait without an end.
    return saveTogether(this.#database, (transaction) => {
      transaction.set(this.#choice(), { senderId });
      return Promise.resolve();
    });
  }

  #sender(id: string) {
    return doc(this.#database, 'senders', id);
  }

  #choice() {
    return doc(this.#database, 'settings', 'sender');
  }
}
