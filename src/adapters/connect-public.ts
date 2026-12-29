import { initializeApp, setLogLevel } from 'firebase/app';
import { getFirestore, type Firestore } from 'firebase/firestore/lite';
import { hostedSettings } from './hosted-settings.ts';

/**
 * Opens the database for a visitor. It uses the small version of Firestore without sign-in, so an
 * owner who is signed in to the panel in the same browser is a visitor here too.
 */
export async function connectPublic(): Promise<Firestore> {
  // Otherwise Firestore can write a failed request to the console, with the code of the customer.
  setLogLevel('silent');
  return import.meta.env.DEV
    ? (await import('./connect-public-local.ts')).connectPublicLocal()
    : getFirestore(initializeApp(await hostedSettings()));
}
