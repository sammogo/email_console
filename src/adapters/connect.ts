import { setLogLevel } from 'firebase/app';
import type { Access } from '../modules/access/access.ts';
import type { AddServices, CustomerStore } from '../modules/contacts/customers.ts';
import type { ImportStore } from '../modules/contacts/import-customers.ts';
import type { GroupServices } from '../modules/groups/groups.ts';
import type { SuppressionServices } from '../modules/suppression/do-not-send.ts';
import { connectHosted } from './connect-hosted.ts';
import { FirebaseAccess } from './firebase-access.ts';
import { FirebaseCustomers } from './firebase-customers.ts';
import { FirebaseGroups } from './firebase-groups.ts';
import { FirebaseSuppressions } from './firebase-suppressions.ts';
import { systemClock } from './system-clock.ts';
import { randomBytes, sha256 } from './web-crypto.ts';

/** The outside services that the screens use. */
export interface Services extends AddServices, GroupServices, SuppressionServices {
  access: Access;
  customers: CustomerStore & ImportStore;
}

/** Connects to real Firebase on the hosted site, and only to the emulators during development. */
export async function connect(): Promise<Services> {
  // After a failed request, Firestore writes the whole request to the console, with customer details.
  setLogLevel('silent');
  const connection = import.meta.env.DEV
    ? (await import('./connect-local.ts')).connectLocal()
    : await connectHosted();
  return {
    access: new FirebaseAccess(connection),
    customers: new FirebaseCustomers(connection.firestore),
    groups: new FirebaseGroups(connection.firestore),
    suppressions: new FirebaseSuppressions(connection.firestore),
    clock: systemClock,
    sha256,
    randomBytes,
  };
}
