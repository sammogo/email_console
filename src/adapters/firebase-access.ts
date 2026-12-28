import { FirebaseError } from 'firebase/app';
import { onAuthStateChanged, signOut, type Auth } from 'firebase/auth';
import { doc, getDocFromServer, type Firestore } from 'firebase/firestore';
import type { Access } from '../modules/access/access.ts';

/** The parts of Firebase that differ between the hosted and the local site. */
export interface Connection {
  auth: Auth;
  firestore: Firestore;
  signIn(address?: string): Promise<unknown>;
}

const STOPPED_BY_OWNER = [
  'auth/popup-closed-by-user',
  'auth/cancelled-popup-request',
  'auth/user-cancelled',
];

const hasCode = (error: unknown, codes: readonly string[]) =>
  error instanceof FirebaseError && codes.includes(error.code);

export class FirebaseAccess implements Access {
  readonly #connection: Connection;

  constructor(connection: Connection) {
    this.#connection = connection;
  }

  onAccount(listener: (address: string | null) => void): () => void {
    return onAuthStateChanged(this.#connection.auth, (user) =>
      listener(user?.email?.toLowerCase() ?? null),
    );
  }

  async isApproved(address: string): Promise<boolean> {
    try {
      const entry = doc(this.#connection.firestore, 'allowedUsers', address);
      return (await getDocFromServer(entry)).exists();
    } catch (error) {
      // The security rules refuse every account that is not approved.
      if (hasCode(error, ['permission-denied'])) return false;
      throw error;
    }
  }

  async signIn(address?: string): Promise<void> {
    try {
      await this.#connection.signIn(address);
    } catch (error) {
      if (!hasCode(error, STOPPED_BY_OWNER)) throw error;
    }
  }

  signOut(): Promise<void> {
    return signOut(this.#connection.auth);
  }
}
