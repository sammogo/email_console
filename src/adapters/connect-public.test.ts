import { initializeApp, setLogLevel } from 'firebase/app';
import { connectFirestoreEmulator, getFirestore } from 'firebase/firestore/lite';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import firebaseConfig from '../../firebase.json';
import { connectPublic } from './connect-public.ts';

vi.mock('firebase/app', async (original) => ({
  ...(await original<typeof import('firebase/app')>()),
  initializeApp: vi.fn(() => 'app'),
  setLogLevel: vi.fn(),
}));
vi.mock('firebase/firestore/lite', () => ({
  getFirestore: vi.fn(() => 'firestore'),
  connectFirestoreEmulator: vi.fn(),
}));

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.clearAllMocks();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

it('EC-025: uses only the emulator during development', async () => {
  expect(await connectPublic()).toBe('firestore');
  expect(initializeApp).toHaveBeenCalledExactlyOnceWith({
    projectId: 'demo-email-console',
    apiKey: 'local',
  });
  const { host, port } = firebaseConfig.emulators.firestore;
  expect(connectFirestoreEmulator).toHaveBeenCalledExactlyOnceWith('firestore', host, port);
  expect(fetchMock).not.toHaveBeenCalled();
  expect(setLogLevel).toHaveBeenCalledExactlyOnceWith('silent');
});

describe('the hosted page', () => {
  beforeEach(() => {
    vi.stubEnv('DEV', false);
    return () => vi.unstubAllEnvs();
  });

  it('EC-025: loads its settings from Firebase Hosting and uses no emulator', async () => {
    const settings = { projectId: 'demo-hosted' };
    fetchMock.mockResolvedValue(Response.json(settings));
    expect(await connectPublic()).toBe('firestore');
    expect(fetchMock.mock.calls).toEqual([['/__/firebase/init.json']]);
    expect(initializeApp).toHaveBeenCalledExactlyOnceWith(settings);
    expect(getFirestore).toHaveBeenCalledExactlyOnceWith('app');
    expect(connectFirestoreEmulator).not.toHaveBeenCalled();
    expect(setLogLevel).toHaveBeenCalledExactlyOnceWith('silent');
  });

  it('EC-025 AC-7: reports a lost connection', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(connectPublic()).rejects.toMatchObject({ code: 'unavailable' });
  });
});
