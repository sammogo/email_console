import { initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, signInWithPopup } from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';
import type { Connection } from './firebase-access.ts';
import { hostedSettings } from './hosted-settings.ts';

export async function connectHosted(): Promise<Connection> {
  const app = initializeApp(await hostedSettings());
  const auth = getAuth(app);
  // Without this, Google silently picks the last account again.
  const google = new GoogleAuthProvider().setCustomParameters({ prompt: 'select_account' });
  return { auth, firestore: getFirestore(app), signIn: () => signInWithPopup(auth, google) };
}
