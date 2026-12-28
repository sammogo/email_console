import { initializeApp } from 'firebase/app';
import {
  browserLocalPersistence,
  connectAuthEmulator,
  GoogleAuthProvider,
  initializeAuth,
  signInWithCredential,
} from 'firebase/auth';
import { connectFirestoreEmulator, getFirestore } from 'firebase/firestore';
import firebaseConfig from '../../firebase.json';
import type { Connection } from './firebase-access.ts';

const PROJECT_ID = 'demo-email-console';
const OWNER = 'owner@example.com';
const emulators = firebaseConfig.emulators;

/** Uses only the local emulators. The hosted build does not contain this file. */
export function connectLocal(): Connection {
  const app = initializeApp({ projectId: PROJECT_ID, apiKey: 'local' });
  // getAuth() would prepare the Google window, which contacts the internet on phones.
  const auth = initializeAuth(app, { persistence: browserLocalPersistence });
  connectAuthEmulator(auth, `http://${emulators.auth.host}:${emulators.auth.port}`, {
    disableWarnings: true,
  });
  const firestore = getFirestore(app);
  connectFirestoreEmulator(firestore, emulators.firestore.host, emulators.firestore.port);

  const signIn = async (address = '') => {
    const email = address.trim();
    const sub = email.toLowerCase();
    if (sub === OWNER) await approveOwner();
    const claims = JSON.stringify({ sub, email, email_verified: true });
    return signInWithCredential(auth, GoogleAuthProvider.credential(claims));
  };
  return { auth, firestore, signIn };
}

/** The emulator accepts "Bearer owner" as an administrator. Real Firebase does not. */
async function approveOwner(): Promise<void> {
  const { host, port } = emulators.firestore;
  const documents = `http://${host}:${port}/v1/projects/${PROJECT_ID}/databases/(default)/documents`;
  const response = await fetch(`${documents}/allowedUsers/${OWNER}`, {
    method: 'PATCH',
    headers: { Authorization: 'Bearer owner' },
    body: JSON.stringify({ fields: {} }),
  });
  if (!response.ok) throw new Error(`Could not approve the local owner: ${response.status}`);
}
