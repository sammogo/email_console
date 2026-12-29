import { FirebaseError } from 'firebase/app';
import { onSnapshot, type DocumentReference, type DocumentSnapshot } from 'firebase/firestore';
import type { StopWatching, Watcher } from '../shared/watcher.ts';

/**
 * Follows one entry. Firestore counts a read at first and for each change, and none in between.
 *
 * Without a connection, Firestore gives what it remembers. When it remembers nothing, it says that
 * the entry does not exist, although nobody knows that. This becomes an error here.
 */
export function watchEntry<T>(
  entry: DocumentReference,
  { onValue, onError }: Watcher<T>,
  read: (entry: DocumentSnapshot) => T,
): StopWatching {
  let isKnown = false;
  return onSnapshot(
    entry,
    // Otherwise Firestore does not tell when the connection is lost and when it is back.
    { includeMetadataChanges: true },
    (snapshot) => {
      const isLive = !snapshot.metadata.fromCache;
      isKnown ||= isLive || snapshot.exists();
      if (isKnown) onValue(read(snapshot), isLive);
      else onError(new FirebaseError('unavailable', 'No connection.'));
    },
    onError,
  );
}
