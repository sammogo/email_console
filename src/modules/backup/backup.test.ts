import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { FakeBackups } from '../../adapters/fakes/fake-backups.ts';
import { FakeClock } from '../../adapters/fakes/fake-clock.ts';
import {
  makeBackup,
  MAX_RECORDS,
  type BackupFile,
  type BackupKind,
  type BackupResult,
} from './backup.ts';

const LEFT_OUT = 'left out';
/** The decision for every path in firestore.rules. The reasons are at the top of backup.ts. */
const DECISIONS: Record<string, BackupKind | typeof LEFT_OUT> = {
  'allowedUsers/{address}': LEFT_OUT,
  'settings/business': 'settings',
  'senders/{id}': LEFT_OUT,
  'settings/sender': LEFT_OUT,
  'settings/sending': 'settings',
  'campaigns/{id}': 'campaigns',
  'campaigns/{id}/recipients/{customerId}': 'campaignRecipients',
  'campaigns/{id}/pictures/{number}': 'campaignPictures',
  'customers/{id}': 'customers',
  'groups/{id}': 'groups',
  'groupNames/{name}': LEFT_OUT,
  'templates/{id}': 'templates',
  'templates/{id}/pictures/{number}': 'templatePictures',
  'testEmails/{id}': LEFT_OUT,
  'testEmails/{id}/pictures/{number}': LEFT_OUT,
  'unsubscribeLinks/{code}': 'unsubscribeLinks',
  'unsubscribes/{code}': 'unsubscribes',
  'erasures/{code}': 'erasures',
  'movedAddresses/{customerId}': 'movedAddresses',
  'suppressions/{customerId}': 'suppressions',
  'worker/{id}': LEFT_OUT,
};
const NOTHING = {
  ...{ customers: 0, groups: 0, templates: 0, templatePictures: 0, campaigns: 0 },
  ...{ campaignRecipients: 0, campaignPictures: 0, settings: 0, suppressions: 0 },
  ...{ unsubscribeLinks: 0, unsubscribes: 0, movedAddresses: 0, erasures: 0 },
};

let backups: FakeBackups;
let clock: FakeClock;
beforeEach(() => {
  backups = new FakeBackups();
  clock = new FakeClock();
});

const put = (path: string, data: Record<string, unknown> = {}) => backups.records.set(path, data);
const putMany = (collection: string, count: number) => {
  for (let index = 0; index < count; index++) {
    const id = `${index}`.padStart(5, '0');
    put(`${collection}/${id}`, { linkCode: id });
  }
};
const make = () => makeBackup({ backups, clock }, () => true);
const ready = (result: BackupResult) => {
  if (result.status !== 'ready') throw new Error(`The backup is "${result.status}".`);
  return result;
};
const read = (result: BackupResult) => JSON.parse(ready(result).parts.join('')) as BackupFile;
const pathsOf = (file: BackupFile, kind: BackupKind) => file.records[kind].map(({ path }) => path);
const pagesOf = (collection: string) =>
  backups.pages.filter((page) => page.collection === collection).map(({ size }) => size);

describe('what is in the file', () => {
  it('AC-2, AC-3: there is a decision for every collection in the rules', async () => {
    const rules = readFileSync('firestore.rules', 'utf8');
    const inRules = [...rules.matchAll(/^ *match \/(.+) \{$/gm)]
      .map(([, path]) => path!)
      .filter((path) => path !== 'databases/{database}/documents' && path !== '{document=**}');
    expect(inRules.sort()).toEqual(Object.keys(DECISIONS).sort());

    const expected: Record<string, string[]> = {};
    for (const [pattern, kind] of Object.entries(DECISIONS)) {
      const path = pattern.replaceAll(/\{\w+\}/g, 'one');
      put(path, { status: 'finished', linkCode: 'one', mark: `in ${path}` });
      if (kind !== LEFT_OUT) (expected[kind] ??= []).push(path);
    }
    const file = read(await make());
    const found = Object.entries(file.records).map(([kind, records]) => [
      kind,
      records.map(({ path }) => path),
    ]);
    expect(Object.fromEntries(found)).toEqual(expected);
    expect(file.records.customers).toEqual([
      {
        path: 'customers/one',
        data: { status: 'finished', linkCode: 'one', mark: 'in customers/one' },
      },
    ]);
    expect(file.counts).toEqual({
      ...Object.fromEntries(Object.keys(NOTHING).map((kind) => [kind, 1])),
      settings: 2,
    });
  });

  it('AC-3: holds the version and the date, but no list of approved or sending accounts', async () => {
    const [owner, helper] = ['owner@example.com', 'helper@example.com'];
    put(`allowedUsers/${owner}`);
    put(`allowedUsers/${helper}`);
    put('senders/account-1', { email: 'shop@example.com' });
    put('settings/sender', { senderId: 'account-1' });
    // The one exception: a campaign keeps who made and confirmed it, because the history shows it.
    const campaign = { status: 'finished', createdBy: owner, confirmedBy: owner };
    put('campaigns/a', campaign);
    put('campaigns/a/recipients/ana', { status: 'sent', senderId: 'account-1' });
    const result = ready(await make());
    const { app, formatVersion, createdAt, records } = read(result);
    expect({ app, formatVersion, createdAt }).toEqual({
      app: 'email-console',
      formatVersion: 1,
      createdAt: { $date: Date.parse('2026-01-05T09:00:00.000Z') },
    });
    expect(records.campaignRecipients).toEqual([
      { path: 'campaigns/a/recipients/ana', data: { status: 'sent' } },
    ]);
    expect(records.campaigns).toEqual([{ path: 'campaigns/a', data: campaign }]);
    const text = result.parts.join('');
    // Only in the two fields above.
    expect(text.split(owner)).toHaveLength(3);
    expect(text).not.toMatch(/account-1|helper@example\.com|shop@example\.com|allowedUsers/);
  });

  it('AC-2: keeps dates to the millisecond and pictures to the byte, at any depth', async () => {
    const date = new Date(1_767_604_000_123);
    const campaign = {
      status: 'finished',
      name: 'Spring "sale"\n🌷',
      confirmedAt: date,
      finishedAt: new Date(0),
      counts: { total: 2, sent: 1, failed: 0, uncertain: 0, skipped: 1 },
      template: { subject: 'Hello', updatedAt: date },
      audience: { everyone: false, customerIds: ['ana'], linkCodes: ['ab'] },
      nothing: null,
      times: [date],
    };
    put('campaigns/a', campaign);
    put('campaigns/a/pictures/1', { data: new Uint8Array([0, 128, 255]), alt: 'A rose' });
    put('campaigns/a/recipients/ana', { status: 'skipped', reason: 'unsubscribed' });
    const { records } = read(await make());
    const $date = 1_767_604_000_123;
    expect(records.campaigns[0]!.data).toEqual({
      ...campaign,
      confirmedAt: { $date },
      finishedAt: { $date: 0 },
      template: { subject: 'Hello', updatedAt: { $date } },
      times: [{ $date }],
    });
    expect(records.campaignPictures[0]!.data).toEqual({ data: { $bytes: 'AID/' }, alt: 'A rose' });
    expect(records.campaignRecipients[0]!.data).toEqual({
      status: 'skipped',
      reason: 'unsubscribed',
    });
  });

  it('leaves out what a stopped attempt left in a draft', async () => {
    put('campaigns/draft', { status: 'draft', name: 'Next' });
    put('campaigns/draft/recipients/ana', { firstName: 'Ana' });
    put('campaigns/draft/pictures/1');
    put('campaigns/next', { status: 'preparing' });
    put('campaigns/next/recipients/bea', { firstName: 'Bea' });
    const file = read(await make());
    expect(pathsOf(file, 'campaigns')).toEqual(['campaigns/draft', 'campaigns/next']);
    expect(pathsOf(file, 'campaignRecipients')).toEqual(['campaigns/next/recipients/bea']);
    expect(file.counts.campaignPictures).toBe(0);
  });

  it('an empty database gives a valid file', async () => {
    const result = ready(await make());
    const file = read(result);
    expect(file.counts).toEqual(NOTHING);
    expect(file.withoutRecipients).toEqual([]);
    expect(Object.keys(file.records)).toEqual(Object.keys(NOTHING));
    expect(Object.values(file.records).flat()).toEqual([]);
    expect(result).toMatchObject({ leftOut: [], hasOpenErasures: false });
  });

  it('AC-1: the name has the date of this device', async () => {
    const at = (now: Date) => makeBackup({ backups, clock: { now: () => now } }, () => true);
    // The first and last minute of a day, in the time zone of this computer.
    const names = [new Date(2026, 0, 5, 0, 1), new Date(2026, 11, 31, 23, 59)].map(
      async (now) => ready(await at(now)).fileName,
    );
    expect(await Promise.all(names)).toEqual([
      'email-console-backup-2026-01-05.json',
      'email-console-backup-2026-12-31.json',
    ]);
  });

  it.each([
    ['open', [{ done: true }, { done: false }], true],
    ['of unknown state', [{}, { done: true }], true],
    ['done', [{ done: true }], false],
  ])('tells whether a request to erase is %s', async (_name, requests, expected) => {
    requests.forEach((request, index) => put(`erasures/${index}`, request));
    expect(ready(await make()).hasOpenErasures).toBe(expected);
  });
});

describe('page by page', () => {
  it('reads 500 records at a time, and 50 when they are large', async () => {
    putMany('customers', 1000);
    putMany('suppressions', 501);
    putMany('templates', 51);
    putMany('campaigns', 50);
    const file = read(await make());
    expect(pagesOf('customers')).toEqual([500, 500, 0]);
    expect(pagesOf('suppressions')).toEqual([500, 1]);
    expect(pagesOf('templates')).toEqual([50, 1]);
    expect(pagesOf('campaigns')).toEqual([50, 0]);
    for (const kind of ['customers', 'suppressions', 'templates', 'campaigns'] as const) {
      const paths = [...backups.records.keys()].filter((path) => path.startsWith(`${kind}/`));
      expect(pathsOf(file, kind)).toEqual(paths);
    }
  });

  it('asks at most 10 things at the same time', async () => {
    putMany('templates', 25);
    let open = 0;
    let most = 0;
    backups.before = async () => {
      open += 1;
      most = Math.max(most, open);
      await new Promise((resolve) => setTimeout(resolve));
      open -= 1;
    };
    expect(read(await make()).counts.templates).toBe(25);
    expect(most).toBe(10);
  });
});

describe('data that changes meanwhile', () => {
  /** Does something once, right before the given step for the second page or the only one. */
  const once = (wanted: string, turn: number, change: () => void) => {
    let seen = 0;
    backups.before = (step) => {
      if (step === wanted && ++seen === turn) change();
    };
  };

  it.each([
    ['later in the list', 'customers/00001', 'customers/99999'],
    ['earlier in the list', 'customers/00700', 'customers/!'],
  ])('a customer who moves to an ID %s is there once', async (_name, from, to) => {
    putMany('customers', 900);
    once('page customers', 2, () => {
      put(to, backups.records.get(from));
      backups.records.delete(from);
      put(`movedAddresses/${from.slice(-5)}`, { linkCode: from.slice(-5) });
    });
    const file = read(await make());
    const codes = file.records.customers.map(({ data }) => data['linkCode']);
    expect(codes).toHaveLength(900);
    expect(new Set(codes).size).toBe(900);
    expect(file.counts.movedAddresses).toBe(1);
  });

  it('a customer who is deleted after she was read has her request to erase', async () => {
    putMany('customers', 900);
    once('page customers', 2, () => {
      backups.records.delete('customers/00001');
      put('erasures/00001', { customerId: '00001', done: false });
    });
    const result = await make();
    const file = read(result);
    expect(pathsOf(file, 'customers')).toContain('customers/00001');
    expect(pathsOf(file, 'erasures')).toEqual(['erasures/00001']);
    expect(ready(result).hasOpenErasures).toBe(true);
  });

  it.each([
    ['campaign', 'campaignRecipients', 'page templates'],
    ['customer', 'customers', 'page groups'],
  ] as const)(
    'warns when the job erases her while the file is made, after her %s entry was read',
    async (_name, kind, deletedBefore) => {
      put('customers/ana', { linkCode: 'ab', firstName: 'Ana' });
      put('campaigns/a', { status: 'finished' });
      put('campaigns/a/recipients/ana', { linkCode: 'ab', firstName: 'Ana', status: 'sent' });
      backups.before = (step) => {
        if (step === deletedBefore) {
          backups.records.delete('customers/ana');
          put('erasures/ab', { customerId: 'ana', done: false });
        }
        // The cloud job finishes just before the requests are read.
        if (step === 'page erasures') {
          put('campaigns/a/recipients/ana', { isErased: true, status: 'sent' });
          put('erasures/ab', { customerId: 'ana', done: true });
        }
      };
      const result = ready(await make());
      // The file names her, although she is erased everywhere else.
      expect(read(result).records[kind][0]!.data['firstName']).toBe('Ana');
      expect(result.hasOpenErasures).toBe(true);
    },
  );

  it.each(['email', 'firstName', 'lastName'])(
    'warns about a finished request when only her %s is in the file',
    async (field) => {
      put('campaigns/a', { status: 'cancelled' });
      put('campaigns/a/recipients/ana', { linkCode: 'ab', [field]: 'Ana' });
      put('erasures/ab', { customerId: 'ana', done: true });
      expect(ready(await make()).hasOpenErasures).toBe(true);
    },
  );

  it('does not warn about a finished request when the file does not name her', async () => {
    const nobody = { email: '', firstName: '', lastName: '', isErased: true };
    put('erasures/ab', { customerId: 'ana', done: true });
    put('campaigns/a', { status: 'finished' });
    put('campaigns/a/recipients/ana', { linkCode: 'ab', ...nobody });
    // A damaged entry without a link code.
    put('campaigns/a/recipients/bea', { firstName: 'Bea' });
    // A draft holds only her ID and code. The rest is of an attempt that stopped.
    const audience = { customerIds: ['ana'], linkCodes: ['ab'] };
    put('campaigns/draft', { status: 'draft', audience });
    put('campaigns/draft/recipients/ana', { linkCode: 'ab', firstName: 'Ana' });
    // She was added again, with the same address and a new link code.
    put('customers/ana', { linkCode: 'cd', firstName: 'Ana' });
    put('campaigns/b', { status: 'finished' });
    put('campaigns/b/recipients/ana', { linkCode: 'cd', firstName: 'Ana' });
    expect(ready(await make()).hasOpenErasures).toBe(false);
  });

  it('does not warn about somebody whose campaign entry was left out', async () => {
    put('erasures/ab', { customerId: 'ana', done: true });
    put('campaigns/a', { status: 'finished' });
    put('campaigns/a/recipients/ana', { linkCode: 'ab', firstName: 'Ana' });
    const count = backups.count.bind(backups);
    backups.count = (name) =>
      name === 'customers' ? Promise.resolve(MAX_RECORDS - 4) : count(name);
    const result = ready(await make());
    expect(result.leftOut).toHaveLength(1);
    expect(result.hasOpenErasures).toBe(false);
  });

  it('a customer who unsubscribes while the customers are read is blocked in the file', async () => {
    putMany('customers', 900);
    once('page customers', 2, () => {
      put('unsubscribes/00001', { applied: true });
      put('suppressions/00001', { unsubscribedVia: 'link' });
    });
    const file = read(await make());
    expect(pathsOf(file, 'unsubscribes')).toEqual(['unsubscribes/00001']);
    expect(pathsOf(file, 'suppressions')).toEqual(['suppressions/00001']);
  });

  it.each([
    ['confirmed', 'draft', 'running', []],
    ['cancelled', 'running', 'cancelled', ['campaigns/a/recipients/ana']],
    ['deleted', 'draft', undefined, []],
  ])('a campaign that is %s meanwhile stays as it was read', async (_name, from, to, expected) => {
    put('campaigns/a', { status: from });
    if (from === 'running') put('campaigns/a/recipients/ana', { status: 'waiting' });
    once('page templates', 1, () => {
      if (!to) backups.records.delete('campaigns/a');
      else put('campaigns/a', { status: to });
      if (to === 'running') put('campaigns/a/recipients/ana', { status: 'waiting' });
    });
    const file = read(await make());
    expect(file.records.campaigns).toEqual([{ path: 'campaigns/a', data: { status: from } }]);
    expect(pathsOf(file, 'campaignRecipients')).toEqual(expected);
    expect(file.counts.campaignRecipients).toBe(expected.length);
  });

  it('reads what protects customers after them, and links after requests', async () => {
    await make();
    const pages = backups.steps.filter((step) => !step.startsWith('count '));
    expect(pages).toEqual([
      ...['page campaigns', 'page templates', 'page customers', 'page groups'],
      ...['read settings/business', 'read settings/sending'],
      ...['page unsubscribes', 'page unsubscribeLinks', 'page movedAddresses'],
      ...['page suppressions', 'page erasures'],
    ]);
  });
});

describe('AC-5: too many records', () => {
  /** Settings count as 2, also when there are none. */
  const REST = MAX_RECORDS - 2;
  const campaign = (id: string, day: number | undefined, size: number, status = 'finished') => {
    const confirmedAt = day === undefined ? 'May' : new Date(Date.UTC(2026, 0, day));
    put(`campaigns/${id}`, { name: `Campaign ${id}`, status, confirmedAt });
    putMany(`campaigns/${id}/recipients`, size);
  };
  const recipientsOf = (file: BackupFile) => [
    ...new Set(pathsOf(file, 'campaignRecipients').map((path) => path.split('/')[1])),
  ];

  it('leaves nothing out at exactly 40,000', async () => {
    campaign('a', 1, 10);
    putMany('customers', REST - 11);
    const result = ready(await make());
    expect(result.leftOut).toEqual([]);
    expect(read(result).counts.campaignRecipients).toBe(10);
  });

  it('leaves out the oldest finished campaigns until it fits, and names them', async () => {
    campaign('new', 9, 10);
    campaign('old', 2, 10);
    campaign('older', 1, 10);
    campaign('cancelled', 1, 10, 'cancelled');
    campaign('running', 1, 10, 'running');
    campaign('empty', 1, 0);
    // 50 recipients and 6 campaigns. It is 11 too many, so one campaign is not enough.
    putMany('customers', REST - 56 + 11);
    const result = ready(await make());
    const names = (day: (value: number) => unknown) => [
      { id: 'older', name: 'Campaign older', confirmedAt: day(1) },
      { id: 'old', name: 'Campaign old', confirmedAt: day(2) },
    ];
    expect(result.leftOut).toEqual(names((day) => new Date(Date.UTC(2026, 0, day))));
    const file = read(result);
    expect(file.withoutRecipients).toEqual(names((day) => ({ $date: Date.UTC(2026, 0, day) })));
    expect(recipientsOf(file)).toEqual(['cancelled', 'new', 'running']);
    expect(file.counts).toMatchObject({ campaigns: 6, campaignRecipients: 30 });
    expect(backups.steps).not.toContain('page campaigns/old/recipients');
  });

  it('a campaign with a damaged date and name counts as the oldest', async () => {
    campaign('a', 1, 10);
    campaign('b', undefined, 10);
    put('campaigns/b', { status: 'finished', confirmedAt: 'May', name: 5 });
    putMany('customers', REST - 22 + 1);
    expect(ready(await make()).leftOut).toEqual([{ id: 'b', name: '' }]);
  });

  it('also counts pictures', async () => {
    campaign('a', 1, 10);
    put('campaigns/a/pictures/1');
    put('templates/t');
    put('templates/t/pictures/1');
    putMany('customers', REST - 14 + 1);
    const result = ready(await make());
    expect(result.leftOut).toHaveLength(1);
    expect(read(result).counts).toMatchObject({ campaignPictures: 1, templatePictures: 1 });
  });

  it('makes no file when it does not fit without any of them', async () => {
    campaign('a', 1, 10);
    campaign('b', 1, 10, 'cancelled');
    putMany('customers', REST - 12 + 1);
    expect(await make()).toEqual({ status: 'too-large', records: MAX_RECORDS + 1 });
    expect(pagesOf('customers')).toEqual([]);
  });

  it('reads nothing at all when the other records alone are too many', async () => {
    putMany('customers', REST + 1);
    expect(await make()).toEqual({ status: 'too-large', records: MAX_RECORDS + 1 });
    expect(backups.pages).toEqual([]);
  });
});

describe('a backup that ends early', () => {
  const fill = () => {
    put('campaigns/a', { status: 'finished' });
    put('campaigns/a/recipients/ana');
    put('templates/t');
    put('customers/ana', { linkCode: 'ab' });
  };

  it('AC-4: fails with the cause, whichever read fails', async () => {
    fill();
    await make();
    const steps = backups.steps.length;
    expect(steps).toBeGreaterThan(20);
    for (let stepsLeft = 0; stepsLeft < steps; stepsLeft++) {
      backups.stepsLeft = stepsLeft;
      await expect(make()).rejects.toBe(backups.problem);
    }
    backups.stepsLeft = steps;
    expect((await make()).status).toBe('ready');
  });

  it('stops before the next step when nobody waits for it any more', async () => {
    fill();
    await make();
    const steps = backups.steps.length;
    for (let wanted = 1; wanted <= steps; wanted++) {
      backups.steps.length = 0;
      const result = await makeBackup({ backups, clock }, () => backups.steps.length < wanted);
      expect(result).toEqual({ status: 'stopped' });
      // Up to 10 small requests, or the 2 settings, belong to one step.
      expect(backups.steps.length).toBeLessThan(wanted + 10);
    }
  });
});
