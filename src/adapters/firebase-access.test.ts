import { FirebaseError } from 'firebase/app';
import { onAuthStateChanged, signOut, type Auth, type User } from 'firebase/auth';
import { doc, getDocFromServer, type Firestore } from 'firebase/firestore';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FirebaseAccess } from './firebase-access.ts';

vi.mock('firebase/auth', () => ({ onAuthStateChanged: vi.fn(), signOut: vi.fn() }));
vi.mock('firebase/firestore', () => ({ doc: vi.fn(() => 'entry'), getDocFromServer: vi.fn() }));

const auth = 'auth' as unknown as Auth;
const firestore = 'firestore' as unknown as Firestore;
const openSignIn = vi.fn<(address?: string) => Promise<unknown>>();
const access = new FirebaseAccess({ auth, firestore, signIn: openSignIn });

beforeEach(() => {
  vi.clearAllMocks();
  openSignIn.mockReset();
});

describe('the signed-in account', () => {
  it.each([
    ['an address in capital letters', { email: 'Owner@Example.COM' }, 'owner@example.com'],
    ['nobody', null, null],
    ['an account without an address', { email: null }, null],
  ])('reports %s', (_name, user, expected) => {
    const listener = vi.fn();
    const stop = vi.fn();
    vi.mocked(onAuthStateChanged).mockReturnValue(stop);
    expect(access.onAccount(listener)).toBe(stop);
    const [usedAuth, report] = vi.mocked(onAuthStateChanged).mock.calls[0]!;
    expect(usedAuth).toBe(auth);
    (report as (user: User | null) => void)(user as User | null);
    expect(listener.mock.calls).toEqual([[expected]]);
  });

  it('signs out', async () => {
    await access.signOut();
    expect(signOut).toHaveBeenCalledExactlyOnceWith(auth);
  });
});

describe('approval', () => {
  it.each([true, false])('is %s when that is what the entry says', async (exists) => {
    vi.mocked(getDocFromServer).mockResolvedValue({ exists: () => exists } as never);
    expect(await access.isApproved('owner@example.com')).toBe(exists);
    expect(doc).toHaveBeenCalledExactlyOnceWith(firestore, 'allowedUsers', 'owner@example.com');
    expect(getDocFromServer).toHaveBeenCalledExactlyOnceWith('entry');
  });

  it('is refused when the database denies access', async () => {
    vi.mocked(getDocFromServer).mockRejectedValue(new FirebaseError('permission-denied', 'No.'));
    expect(await access.isApproved('stranger@example.com')).toBe(false);
  });

  it.each([new FirebaseError('unavailable', 'Offline.'), new Error('Something else')])(
    'is unknown after "$message"',
    async (error) => {
      vi.mocked(getDocFromServer).mockRejectedValue(error);
      await expect(access.isApproved('owner@example.com')).rejects.toBe(error);
    },
  );
});

describe('signing in', () => {
  it('passes the address on', async () => {
    openSignIn.mockResolvedValue({});
    await access.signIn('owner@example.com');
    expect(openSignIn.mock.calls).toEqual([['owner@example.com']]);
  });

  it.each(['auth/popup-closed-by-user', 'auth/cancelled-popup-request', 'auth/user-cancelled'])(
    'is not an error when the owner stops it (%s)',
    async (code) => {
      openSignIn.mockRejectedValue(new FirebaseError(code, 'Closed.'));
      await expect(access.signIn()).resolves.toBeUndefined();
    },
  );

  it.each([
    new FirebaseError('auth/network-request-failed', 'No connection.'),
    new Error('Something else'),
  ])('reports "$message"', async (error) => {
    openSignIn.mockRejectedValue(error);
    await expect(access.signIn()).rejects.toBe(error);
  });
});
