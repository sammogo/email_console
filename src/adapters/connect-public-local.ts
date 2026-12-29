import { initializeApp } from 'firebase/app';
import { connectFirestoreEmulator, getFirestore, type Firestore } from 'firebase/firestore/lite';
import { emulators, LOCAL_SETTINGS } from './local-settings.ts';

/** Uses only the local emulator. The hosted build does not contain this file. */
export function connectPublicLocal(): Firestore {
  const firestore = getFirestore(initializeApp(LOCAL_SETTINGS));
  connectFirestoreEmulator(firestore, emulators.firestore.host, emulators.firestore.port);
  return firestore;
}
