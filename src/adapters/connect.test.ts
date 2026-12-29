import { initializeApp, setLogLevel } from 'firebase/app';
import {
  connectAuthEmulator,
  getAuth,
  GoogleAuthProvider,
  initializeAuth,
  signInWithCredential,
  signInWithPopup,
} from 'firebase/auth';
import { connectFirestoreEmulator, getFirestore } from 'firebase/firestore';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import firebaseConfig from '../../firebase.json';
import { connect } from './connect.ts';

vi.mock('firebase/app', async (original) => ({
  ...(await original<typeof import('firebase/app')>()),
  initializeApp: vi.fn(() => 'app'),
  setLogLevel: vi.fn(),
}));
vi.mock('firebase/auth', async (original) => ({
  ...(await original<typeof import('firebase/auth')>()),
  getAuth: vi.fn(() => 'hosted auth'),
  initializeAuth: vi.fn(() => 'local auth'),
  connectAuthEmulator: vi.fn(),
  signInWithPopup: vi.fn(),
  signInWithCredential: vi.fn(),
}));
vi.mock('firebase/firestore', async (original) => ({
  ...(await original<typeof import('firebase/firestore')>()),
  getFirestore: vi.fn(() => 'firestore'),
  connectFirestoreEmulator: vi.fn(),
}));

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.clearAllMocks();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

/** These tests have no `window`, because connect() must also work without a browser. */
const PANEL = 'http://127.0.0.1:4173';

it.each([
  ['https://shop.example.com', 'https://shop.example.com'],
  ['http://127.0.0.1:4173', 'http://127.0.0.1:4173'],
  ['http://localhost:5173', 'http://127.0.0.1:5173'],
  ['http://localhost', 'http://127.0.0.1'],
  ['http://localhost.example.com', 'http://localhost.example.com'],
])('EC-018: a panel at %s has the site address %s', async (origin, expected) => {
  expect((await connect(origin)).siteAddress).toBe(expected);
});

describe('AC-6: the hosted site', () => {
  const settings = { projectId: 'demo-hosted', authDomain: 'demo-hosted.example.com' };

  beforeEach(() => {
    vi.stubEnv('DEV', false);
    fetchMock.mockResolvedValue(Response.json(settings));
    return () => vi.unstubAllEnvs();
  });

  it('loads its settings from Firebase Hosting and uses no emulator', async () => {
    await connect(PANEL);
    expect(fetchMock.mock.calls).toEqual([['/__/firebase/init.json']]);
    expect(initializeApp).toHaveBeenCalledExactlyOnceWith(settings);
    expect(getAuth).toHaveBeenCalledExactlyOnceWith('app');
    expect(getFirestore).toHaveBeenCalledExactlyOnceWith('app');
    expect(connectAuthEmulator).not.toHaveBeenCalled();
    expect(connectFirestoreEmulator).not.toHaveBeenCalled();
  });

  it('signs in only with the Google window and always asks which account', async () => {
    const { access } = await connect(PANEL);
    await access.signIn();
    expect(signInWithPopup).toHaveBeenCalledOnce();
    const [auth, provider] = vi.mocked(signInWithPopup).mock.calls[0]!;
    expect(auth).toBe('hosted auth');
    expect(provider).toBeInstanceOf(GoogleAuthProvider);
    expect((provider as GoogleAuthProvider).getCustomParameters()).toEqual({
      prompt: 'select_account',
    });
    expect(signInWithCredential).not.toHaveBeenCalled();
  });

  it('reports a problem when the settings cannot be loaded', async () => {
    fetchMock.mockResolvedValue(new Response('', { status: 404 }));
    await expect(connect(PANEL)).rejects.toThrow('Could not load the Firebase settings: 404');
    expect(initializeApp).not.toHaveBeenCalled();
  });

  it('EC-003 AC-5: reports a lost connection as one', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(connect(PANEL)).rejects.toMatchObject({ code: 'unavailable' });
  });
});

it.each([true, false])(
  'EC-003 AC-6: Firebase writes nothing to the console (development: %s)',
  async (development) => {
    vi.stubEnv('DEV', development);
    fetchMock.mockResolvedValue(Response.json({}));
    await connect(PANEL);
    vi.unstubAllEnvs();
    expect(setLogLevel).toHaveBeenCalledExactlyOnceWith('silent');
  },
);

describe('AC-7: the local development site', () => {
  const { auth, firestore } = firebaseConfig.emulators;

  it('connects only to the emulators in firebase.json', async () => {
    await connect(PANEL);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(getAuth).not.toHaveBeenCalled();
    expect(initializeApp).toHaveBeenCalledExactlyOnceWith({
      projectId: 'demo-email-console',
      apiKey: 'local',
    });
    expect(connectAuthEmulator).toHaveBeenCalledExactlyOnceWith(
      'local auth',
      `http://${auth.host}:${auth.port}`,
      { disableWarnings: true },
    );
    expect(connectFirestoreEmulator).toHaveBeenCalledExactlyOnceWith(
      'firestore',
      firestore.host,
      firestore.port,
    );
  });

  it('starts without the Google window, which needs the internet', async () => {
    await connect(PANEL);
    expect(initializeAuth).toHaveBeenCalledOnce();
    const options = vi.mocked(initializeAuth).mock.calls[0]![1];
    expect(Object.keys(options!)).toEqual(['persistence']);
  });

  it('approves the local owner before signing in, also in capital letters', async () => {
    fetchMock.mockResolvedValue(new Response());
    const { access } = await connect(PANEL);
    await access.signIn(' OWNER@example.com ');
    expect(fetchMock.mock.calls).toEqual([
      [
        `http://${firestore.host}:${firestore.port}/v1/projects/demo-email-console/databases/(default)/documents/allowedUsers/owner@example.com`,
        { method: 'PATCH', headers: { Authorization: 'Bearer owner' }, body: '{"fields":{}}' },
      ],
    ]);
    const [usedAuth, credential] = vi.mocked(signInWithCredential).mock.calls[0]!;
    expect(usedAuth).toBe('local auth');
    const { idToken } = credential.toJSON() as { idToken: string };
    expect(JSON.parse(idToken)).toEqual({
      sub: 'owner@example.com',
      email: 'OWNER@example.com',
      email_verified: true,
    });
  });

  it('does not approve any other address', async () => {
    const { access } = await connect(PANEL);
    await access.signIn('stranger@example.com');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(signInWithCredential).toHaveBeenCalledOnce();
  });

  it('does not sign in when the owner could not be approved', async () => {
    fetchMock.mockResolvedValue(new Response('', { status: 500 }));
    const { access } = await connect(PANEL);
    await expect(access.signIn('owner@example.com')).rejects.toThrow(
      'Could not approve the local owner: 500',
    );
    expect(signInWithCredential).not.toHaveBeenCalled();
  });
});
