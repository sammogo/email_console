/** EC-037 AC-5: counts what the real connection code reads when Home opens. */
import type { Firestore } from 'firebase/firestore';
import { beforeEach, expect, it, vi } from 'vitest';
import { loadHome, MOST_RUNNING, type HomeServices } from '../modules/campaigns/home.ts';
import { FakeClock } from './fakes/fake-clock.ts';
import { FirebaseBusiness } from './firebase-business.ts';
import { FirebaseCampaigns } from './firebase-campaigns.ts';
import { FirebaseCustomers } from './firebase-customers.ts';
import { FirebaseDailyLimit } from './firebase-daily-limit.ts';
import { FirebaseSenders } from './firebase-senders.ts';
import { FirebaseTemplates } from './firebase-templates.ts';

type Data = Record<string, unknown>;
type Change = (docs: { id: string; data: () => Data }[]) => typeof docs;

const saved = vi.hoisted(() => ({
  entries: new Map<string, Record<string, unknown>>(),
  reads: 0,
}));

// A small database that counts as Firestore does: each entry, and 1 for a query that finds nothing.
vi.mock('firebase/firestore', async (original) => {
  const { Timestamp } = await original<typeof import('firebase/firestore')>();
  const time = (value: unknown) => (value as { toMillis: () => number }).toMillis();
  return {
    Timestamp,
    documentId: () => 'ID',
    collection: (_database: unknown, name: string) => ({ name, changes: [] }),
    doc: (_database: unknown, name: string, id: string) => `${name}/${id}`,
    query: ({ name }: { name: string }, ...changes: Change[]) => ({ name, changes }),
    limit:
      (count: number): Change =>
      (docs) =>
        docs.slice(0, count),
    where:
      (field: string, _is: string, value: unknown): Change =>
      (docs) =>
        docs.filter((entry) => entry.data()[field] === value),
    orderBy:
      (field: string): Change =>
      (docs) =>
        field === 'ID'
          ? docs
          : docs
              .filter((entry) => field in entry.data())
              .sort((a, b) => time(b.data()[field]) - time(a.data()[field])),
    getDocFromServer: (path: string) => {
      saved.reads += 1;
      return Promise.resolve({ data: () => saved.entries.get(path) });
    },
    getDocsFromServer: ({ name, changes }: { name: string; changes: Change[] }) => {
      const all = [...saved.entries]
        .filter(([path]) => path.startsWith(`${name}/`))
        .map(([path, data]) => ({ id: path.slice(name.length + 1), data: () => data }));
      const docs = changes.reduce((left, change) => change(left), all);
      saved.reads += Math.max(docs.length, 1);
      return Promise.resolve({ docs });
    },
  };
});

const { Timestamp } = await import('firebase/firestore');
const clock = new FakeClock();
const now = Timestamp.fromDate(clock.now());
const database = {} as Firestore;
const services: HomeServices = {
  business: new FirebaseBusiness(database),
  campaigns: new FirebaseCampaigns(database),
  customers: new FirebaseCustomers(database),
  dailyLimit: new FirebaseDailyLimit(database),
  senders: new FirebaseSenders(database),
  templates: new FirebaseTemplates(database),
  clock,
};
const put = (path: string, data: Data) => saved.entries.set(path, data);
const counts = { total: 1400, sent: 100, failed: 0, uncertain: 0, skipped: 0 };
const putCampaigns = (count: number, status: string) => {
  for (let id = 0; id < count; id++) {
    put(`campaigns/${status}${id}`, { name: 'May sale', status, counts, confirmedAt: now });
  }
};

beforeEach(() => {
  saved.entries.clear();
  saved.reads = 0;
  for (let id = 0; id < 1400; id++) {
    const names = { email: `c${id}@example.com`, firstName: 'Ana', lastName: 'Example' };
    put(`customers/${id}`, { ...names, linkCode: `${id}`, createdAt: now });
  }
  for (let id = 0; id < 30; id++) {
    put(`templates/${id}`, { name: 'News' });
    put(`senders/${id}`, { email: `shop${id}@example.com`, lastRunAt: now, emailsLeft: 100 });
    put(`campaigns/draft${id}`, { name: 'Draft', status: 'draft' });
  }
  put('settings/business', { name: 'Shop', address: '1 Main Street', phone: '555 0100' });
  put('settings/sender', { senderId: '3' });
  put('settings/sending', { dailyLimit: 100 });
});

it('EC-037 AC-5: reads 7 entries for the steps with 1,400 customers', async () => {
  const home = await loadHome(services);
  expect(home).toMatchObject({ kind: 'steps', next: 'campaign', sending: { status: 'ready' } });
  expect(saved.reads).toBe(7);
});

it.each([
  [1, 1, 4],
  [2, 2, 5],
  [7, 7, 10],
  [40, 7, 10],
])(
  'EC-037 AC-5: with %i running campaigns, shows %i and reads %i entries',
  async (count, shown, reads) => {
    putCampaigns(count, 'running');
    putCampaigns(40, 'finished');
    const home = await loadHome(services);
    expect(home).toMatchObject({ kind: 'running', isMore: shown === MOST_RUNNING });
    expect(home.kind === 'running' && home.campaigns).toHaveLength(shown);
    expect(saved.reads).toBe(reads);
  },
);

it('EC-037 AC-5: reads 2 entries when all campaigns are finished', async () => {
  putCampaigns(40, 'finished');
  expect(await loadHome(services)).toMatchObject({ kind: 'last', campaign: { counts } });
  expect(saved.reads).toBe(2);
});

it('EC-037: shows no steps after a campaign with a status that this version does not know', async () => {
  putCampaigns(1, 'a new status');
  expect(await loadHome(services)).toEqual({
    kind: 'last',
    campaign: { id: 'a new status0', name: 'May sale', status: 'a new status', counts },
  });
});
