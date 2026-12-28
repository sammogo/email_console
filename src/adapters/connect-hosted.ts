import { FirebaseError, initializeApp, type FirebaseOptions } from 'firebase/app';
import { getAuth, GoogleAuthProvider, signInWithPopup } from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';
import type { Connection } from './firebase-access.ts';

/** Firebase Hosting serves the settings, so they are not stored in the public repository. */
export async function connectHosted(): Promise<Connection> {
  const response = await fetch('/__/firebase/init.json').catch(() => {
    throw new FirebaseError('unavailable', 'No connection.');
  });
  if (!response.ok) throw new Error(`Could not load the Firebase settings: ${response.status}`);
  const app = initializeApp((await response.json()) as FirebaseOptions);
  const auth = getAuth(app);
  // Without this, Google silently picks the last account again.
  const google = new GoogleAuthProvider().setCustomParameters({ prompt: 'select_account' });
  return { auth, firestore: getFirestore(app), signIn: () => signInWithPopup(auth, google) };
}
