import { doc, onSnapshot, serverTimestamp, type Firestore } from 'firebase/firestore';
import type { NewTestEmail, TestEmailStore } from '../modules/sending/test-email.ts';
import { isOpenTest, readTestStatus, type TestStatus } from '../modules/sending/test-status.ts';
import type { TemplatePicture } from '../modules/templates/pictures.ts';
import { addPictures } from './firebase-templates.ts';
import { saveTogether } from './firebase-transaction.ts';

/**
 * `testEmails/{contentId}-{number}` holds a test email, and `testEmails/{id}/pictures/{1..3}` its
 * pictures. The panel only creates them. The next number is free only when the test before it has
 * its final status, so there is never more than one open test with the same content.
 */
export class FirebaseTestEmails implements TestEmailStore {
  readonly #database: Firestore;

  constructor(database: Firestore) {
    this.#database = database;
  }

  request(contentId: string, test: NewTestEmail, pictures: TemplatePicture[]): Promise<string> {
    return saveTogether(this.#database, async (transaction) => {
      for (let number = 1; ; number += 1) {
        const id = `${contentId}-${number}`;
        const entry = await transaction.get(this.#test(id));
        if (entry.exists()) {
          if (isOpenTest(entry.data()['status'])) return id;
          continue;
        }
        transaction.set(this.#test(id), { ...test, requestedAt: serverTimestamp() });
        addPictures(this.#database, transaction, 'testEmails', id, pictures);
        return id;
      }
    });
  }

  watch(
    id: string,
    onStatus: (status: TestStatus) => void,
    onError: (error: unknown) => void,
  ): () => void {
    return onSnapshot(
      this.#test(id),
      (entry) => {
        // Without a connection, Firestore first says that there is none.
        if (entry.exists()) onStatus(readTestStatus(entry.data()));
      },
      onError,
    );
  }

  #test(id: string) {
    return doc(this.#database, 'testEmails', id);
  }
}
