import { setLogLevel } from 'firebase/app';
import type { Access } from '../modules/access/access.ts';
import { connectHosted } from './connect-hosted.ts';
import { FirebaseAccess } from './firebase-access.ts';

/** The outside services that the screens use. */
export interface Services {
  access: Access;
}

/** Connects to real Firebase on the hosted site, and only to the emulators during development. */
export async function connect(): Promise<Services> {
  // After a failed request, Firestore writes the whole request to the console, with customer details.
  setLogLevel('silent');
  const connection = import.meta.env.DEV
    ? (await import('./connect-local.ts')).connectLocal()
    : await connectHosted();
  return { access: new FirebaseAccess(connection) };
}
