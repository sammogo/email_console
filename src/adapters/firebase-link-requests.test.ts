import { getDoc, setDoc, type Firestore } from 'firebase/firestore/lite';
import { beforeEach, expect, it, vi } from 'vitest';
import { fakeError } from './fakes/fake-error.ts';
import { FirebaseLinkRequests } from './firebase-link-requests.ts';

// Paths become plain text here. tests/rules/unsubscribes.test.ts uses a real database.
vi.mock('firebase/firestore/lite', () => ({
  doc: (database: string, name: string, id: string) => `${database}/${name}/${id}`,
  getDoc: vi.fn(),
  setDoc: vi.fn(),
  serverTimestamp: () => 'server time',
}));

const connect = vi.fn<() => Promise<Firestore>>();
let requests: FirebaseLinkRequests;

beforeEach(() => {
  vi.clearAllMocks();
  connect.mockReset().mockResolvedValue('database' as unknown as Firestore);
  requests = new FirebaseLinkRequests(connect);
});

it.each([true, false])('EC-025 AC-3: reads whether a request exists (%s)', async (exists) => {
  vi.mocked(getDoc).mockResolvedValue({ exists: () => exists } as never);
  expect(await requests.exists('code')).toBe(exists);
  expect(getDoc).toHaveBeenCalledExactlyOnceWith('database/unsubscribes/code');
  expect(setDoc).not.toHaveBeenCalled();
});

it('EC-025 AC-2: saves only the server time and that it is not applied', async () => {
  vi.mocked(setDoc).mockResolvedValue();
  expect(await requests.save('code')).toBe(true);
  expect(setDoc).toHaveBeenCalledExactlyOnceWith('database/unsubscribes/code', {
    at: 'server time',
    applied: false,
  });
});

it('EC-025 AC-6: tells that the database refused a request', async () => {
  vi.mocked(setDoc).mockRejectedValue(fakeError('permission-denied'));
  expect(await requests.save('code')).toBe(false);
});

it.each(['unknown', 'unavailable', 'resource-exhausted'])(
  'EC-025 AC-7: does not take the error "%s" for a refusal',
  async (code) => {
    vi.mocked(setDoc).mockRejectedValue(fakeError(code));
    await expect(requests.save('code')).rejects.toMatchObject({ code });
  },
);

it('EC-025 AC-7: a new try does not wait for a connection that hangs', async () => {
  vi.mocked(setDoc).mockResolvedValue();
  connect.mockReturnValueOnce(new Promise(() => {}));
  void requests.exists('code');
  expect(await requests.save('code')).toBe(true);
  expect(connect).toHaveBeenCalledTimes(2);
});

it('EC-025 AC-7: connects once, but again after a failure', async () => {
  vi.mocked(setDoc).mockResolvedValue();
  connect.mockRejectedValueOnce(fakeError('unavailable'));
  await expect(requests.save('code')).rejects.toMatchObject({ code: 'unavailable' });
  expect(setDoc).not.toHaveBeenCalled();
  expect(await requests.save('code')).toBe(true);
  expect(await requests.save('code')).toBe(true);
  expect(connect).toHaveBeenCalledTimes(2);
});
