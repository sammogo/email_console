import { FirebaseError } from 'firebase/app';
import { runTransaction, type Firestore, type Transaction } from 'firebase/firestore';

/** Reads and saves several things in one step, or nothing. `change` can run more than once. */
export async function saveTogether<T>(
  database: Firestore,
  change: (transaction: Transaction) => Promise<T>,
): Promise<T> {
  try {
    return await runTransaction(database, change);
  } catch (error) {
    // When another device saves at the same moment, the rules compare this change with the newer
    // entry and can refuse it. Firestore does not repeat that, so read everything again once.
    if (!(error instanceof FirebaseError) || error.code !== 'permission-denied') throw error;
    return runTransaction(database, change);
  }
}
