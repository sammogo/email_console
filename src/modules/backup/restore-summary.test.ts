import { beforeEach, describe, expect, it } from 'vitest';
import { FakeBackups } from '../../adapters/fakes/fake-backups.ts';
import { FakeClock } from '../../adapters/fakes/fake-clock.ts';
import {
  FAKE_DATE,
  fakeBackupFile,
  fakeCampaign,
  fakeCode,
  fakeCounts,
  fakeCustomer,
  fakeDraft,
  fakeId,
  fakePicture,
  fakeRecipient,
  fakeTemplate,
  hashOf,
  putCustomer,
} from '../../adapters/fakes/fake-records.ts';
import { planRestore } from './plan-restore.ts';
import { openBackup } from './read-backup.ts';
import { summarize } from './restore-summary.ts';
import { restore } from './restore.ts';

const clock = new FakeClock();
const NONE = { add: 0, change: 0, same: 0 };
let before: FakeBackups;
let now: FakeBackups;
beforeEach(() => {
  before = new FakeBackups();
  now = new FakeBackups();
});
const summary = async () => {
  const file = new Blob([await fakeBackupFile(before)]);
  const opened = await openBackup(file, (text) => Promise.resolve(hashOf(text)));
  if (opened.status !== 'opened') throw new Error(opened.status);
  const plan = await planRestore({ backups: now, clock }, opened.backup, () => true);
  return summarize(plan!);
};
const saveBoth = (path: string, data: Record<string, unknown>) => {
  before.records.set(path, data);
  now.records.set(path, structuredClone(data));
};

it('EC-035: an empty backup changes nothing', async () => {
  const result = await summary();
  expect(result).toEqual({
    madeAt: clock.now(),
    tallies: {
      ...{ customers: NONE, groups: NONE, templates: NONE, settings: NONE, blocks: NONE },
      ...{ campaigns: NONE, recipients: NONE, links: NONE, moved: NONE },
      ...{ pictures: NONE, erasures: NONE },
    },
    ...{ writes: 0, current: 'empty', renamedGroups: [], keptGroups: [], drafts: [] },
    ...{ cancelled: [], finished: [], withoutRecipients: [], canPause: false, twice: 0 },
    ...{ leftOut: 0, withoutPictures: [] },
  });
});

it('EC-035: counts what is added, what changes and what stays, for each kind', async () => {
  const { records } = before;
  for (const name of ['ana', 'bea', 'cleo']) putCustomer(records, name);
  putCustomer(now.records, 'ana');
  putCustomer(now.records, 'bea', { lastName: 'Other' });
  putCustomer(now.records, 'dora');
  saveBoth('groups/a', { name: 'A' });
  saveBoth('groups/b', { name: 'B' });
  now.records.set('groups/b', { name: 'Other' });
  records.set('groups/c', { name: 'C' });
  saveBoth('templates/a', fakeTemplate('A'));
  records.set('templates/b', fakeTemplate('B'));
  const details = { name: 'Sunny Shop', address: '', email: '', phone: '' };
  saveBoth('settings/business', details);
  records.set('settings/sending', { dailyLimit: 20 });
  saveBoth(`suppressions/${fakeId('ana')}`, { bouncedAt: FAKE_DATE });
  records.set(`suppressions/${fakeId('bea')}`, { bouncedAt: FAKE_DATE });
  now.records.set(`suppressions/${fakeId('bea')}`, {
    ...{ unsubscribedAt: FAKE_DATE, unsubscribedVia: 'owner' },
  });
  records.set(`suppressions/${fakeId('cleo')}`, { bouncedAt: FAKE_DATE });
  saveBoth(`movedAddresses/${fakeId('x')}`, { linkCode: fakeCode('ana') });
  records.set(`movedAddresses/${fakeId('y')}`, { linkCode: fakeCode('bea') });
  saveBoth('campaigns/a', fakeCampaign('A', 'cancelled'));
  before.records.set(`campaigns/a/recipients/${fakeId('ana')}`, fakeRecipient('ana', 'sent'));
  records.set('campaigns/b', fakeCampaign('B', 'running'));
  records.set(`campaigns/b/recipients/${fakeId('ana')}`, fakeRecipient('ana', 'sent'));
  // EC-046: one picture is new, one is different, one is equal, and two are only here.
  const inBackup = { 'templates/a': [1, 2], 'templates/b': [1], 'campaigns/b': [1] };
  for (const [owner, numbers] of Object.entries(inBackup)) {
    for (const one of numbers) records.set(`${owner}/pictures/${one}`, fakePicture(one));
  }
  saveBoth('templates/c', fakeTemplate('C'));
  now.records.set('templates/a/pictures/1', fakePicture(1));
  now.records.set('templates/a/pictures/2', fakePicture(9));
  now.records.set('templates/a/pictures/3', fakePicture(3));
  now.records.set('templates/c/pictures/1', fakePicture(1));
  // One request is only in the backup, and one customer of the backup was deleted here.
  putCustomer(records, 'eva');
  putCustomer(now.records, 'eva');
  now.records.delete(`customers/${fakeId('eva')}`);
  const erasure = { requestedAt: FAKE_DATE, done: true };
  now.records.set(`erasures/${fakeCode('eva')}`, { ...erasure, customerId: fakeId('eva') });
  records.set(`unsubscribeLinks/${fakeCode('fay')}`, { customerIds: [fakeId('fay')] });
  records.set(`erasures/${fakeCode('fay')}`, { ...erasure, customerId: fakeId('fay') });

  const { tallies, writes, current, leftOut } = await summary();
  expect(tallies).toEqual({
    customers: { add: 1, change: 1, same: 1 },
    groups: { add: 1, change: 1, same: 1 },
    // A template also changes when only its pictures do.
    templates: { add: 1, change: 2, same: 0 },
    pictures: { add: 2, change: 1, same: 1 },
    settings: { add: 1, change: 0, same: 1 },
    blocks: { add: 1, change: 1, same: 1 },
    campaigns: { add: 1, change: 0, same: 1 },
    recipients: { add: 1, change: 0, same: 1 },
    links: { add: 2, change: 0, same: 3 },
    moved: { add: 1, change: 0, same: 1 },
    erasures: { add: 1, change: 0, same: 0 },
  });
  // A new group has 2 records and a changed name 3. 3 pictures are saved, and 2 removed.
  expect(writes).toBe(2 + 5 + 1 + 1 + 2 + 2 + 2 + 1 + (3 + 2) + 1);
  expect([current, leftOut]).toEqual(['newer', 1]);
});

describe('EC-035: whether data was perhaps lost', () => {
  it.each([
    ['only customers that the backup has', 'ana', 'nothing-newer'],
    ['a new customer', 'dora', 'newer'],
  ])('%s', async (_name, name, expected) => {
    putCustomer(before.records, 'ana');
    putCustomer(now.records, name);
    expect((await summary()).current).toBe(expected);
  });

  it.each([
    [`suppressions/${fakeId('dora')}`, { bouncedAt: FAKE_DATE }],
    [`unsubscribes/${fakeCode('dora')}`, { at: FAKE_DATE, applied: true }],
  ])('a new record at %s', async (path, data) => {
    putCustomer(before.records, 'ana');
    now.records.set(path, data);
    expect((await summary()).current).toBe('newer');
  });
});

it('EC-035: still warns about lost data after a restore into an empty database stopped', async () => {
  putCustomer(before.records, 'ana');
  putCustomer(before.records, 'bea');
  // She pressed "Unsubscribe", and the cloud job had not handled it when the backup was made.
  before.records.set(`unsubscribes/${fakeCode('ana')}`, { at: FAKE_DATE, applied: false });
  const sha256 = (text: string) => Promise.resolve(hashOf(text));
  const opened = await openBackup(new Blob([await fakeBackupFile(before)]), sha256);
  if (opened.status !== 'opened') throw new Error(opened.status);
  const services = { backups: now, clock, sha256 };
  const plan = await planRestore(services, opened.backup, () => true);
  expect(summarize(plan!).current).toBe('empty');
  // It stops after the links and the blocks, so no customer is back yet.
  const isWanted = () => ![...now.records.keys()].some((path) => path.startsWith('suppressions/'));
  expect(await restore(services, plan!, isWanted, () => {})).toEqual({ status: 'stopped' });
  // Nobody knows more than before about who unsubscribed after the backup.
  expect((await summary()).current).toBe('nothing-newer');
});

describe('EC-035: a restore into an empty database that stopped', () => {
  /** Whatever a restore saves in another form than the backup has it. */
  const fill = ({ records }: FakeBackups) => {
    for (const name of ['ana', 'bea', 'cleo']) putCustomer(records, name);
    // Requests that are still open: her own, one that leads to a later code, and one of nobody.
    const open = { at: FAKE_DATE, applied: false };
    for (const name of ['ana', 'gone', 'nobody'])
      records.set(`unsubscribes/${fakeCode(name)}`, open);
    const link = (code: string, ...names: string[]) =>
      records.set(`unsubscribeLinks/${fakeCode(code)}`, { customerIds: names.map(fakeId) });
    link('gone', 'gone');
    link('later', 'gone', 'gone2');
    records.set(`movedAddresses/${fakeId('gone')}`, { linkCode: fakeCode('later') });
    // A block that also counts for her other address.
    link('bea', 'bea', 'bea2');
    records.set(`suppressions/${fakeId('bea')}`, {
      ...{ unsubscribedAt: FAKE_DATE, unsubscribedVia: 'owner' },
    });
    records.set('groups/a', { name: 'Loyal' });
    records.set('groups/b', { name: 'LOYAL' });
    records.set('templates/spring', fakeTemplate('Spring'));
    records.set('settings/sending', { dailyLimit: 300 });
    records.set('campaigns/a', fakeCampaign('Going', 'running'));
    records.set(`campaigns/a/recipients/${fakeId('ana')}`, fakeRecipient('ana', 'waiting'));
    records.set('campaigns/z', fakeDraft('Draft'));
  };
  const sha256 = (text: string) => Promise.resolve(hashOf(text));
  const start = async () => {
    fill(before);
    const opened = await openBackup(new Blob([await fakeBackupFile(before)]), sha256);
    if (opened.status !== 'opened') throw new Error(opened.status);
    return async (stop: number) => {
      const services = { backups: now, clock, sha256 };
      const compare = async () => (await planRestore(services, opened.backup, () => true))!;
      await restore(
        services,
        await compare(),
        () => now.saved.length < stop,
        () => {},
      );
      return summarize(await compare());
    };
  };

  it('warns at every step, and the daily limit comes back as it was', async () => {
    const stopAfter = await start();
    await stopAfter(Infinity);
    const steps = now.saved.length;
    expect(steps).toBeGreaterThan(9);
    const blocks = [...now.records.keys()].filter((path) => path.startsWith('suppressions/'));
    const expected = ['ana', 'bea', 'bea2', 'gone', 'gone2'].map((name) => fakeId(name));
    expect(blocks.map((path) => path.slice(13)).sort()).toEqual(expected.sort());
    for (let stop = 1; stop <= steps; stop++) {
      now = new FakeBackups();
      const { current, canPause, keptLimit, writes } = await stopAfter(stop);
      expect(current, `step ${stop}`).not.toBe('newer');
      expect([canPause, keptLimit, writes === 0]).toEqual([true, undefined, stop === steps]);
    }
  });

  it('warns also when the cloud job has applied a request of somebody in the backup', async () => {
    const stopAfter = await start();
    await stopAfter(6);
    now.records.set(`unsubscribes/${fakeCode('cleo')}`, { at: clock.now(), applied: true });
    now.records.set(`suppressions/${fakeId('cleo')}`, { bouncedAt: clock.now() });
    expect((await stopAfter(0)).current).toBe('nothing-newer');
  });

  it.each([
    [`customers/${fakeId('dora')}`, fakeCustomer('dora')],
    [`suppressions/${fakeId('dora')}`, { bouncedAt: FAKE_DATE }],
    [`unsubscribes/${fakeCode('dora')}`, { at: FAKE_DATE, applied: true }],
  ])('does not warn when %s is certainly newer', async (path, data) => {
    const stopAfter = await start();
    now.records.set(path, data);
    for (const stop of [0, 4, Infinity]) {
      expect(await stopAfter(stop)).toMatchObject({ current: 'newer', canPause: false });
    }
  });
});

it('EC-035: counts whoever is there twice because her address changed', async () => {
  putCustomer(before.records, 'ana');
  putCustomer(before.records, 'bea');
  putCustomer(now.records, 'bea');
  expect((await summary()).twice).toBe(0);
  putCustomer(now.records, 'ann', { linkCode: fakeCode('ana') });
  expect((await summary()).twice).toBe(1);
  // The restore stopped after it brought her old address back.
  putCustomer(now.records, 'ana');
  expect((await summary()).twice).toBe(1);
  // A later backup has both.
  putCustomer(before.records, 'ann', { linkCode: fakeCode('ana') });
  expect((await summary()).twice).toBe(1);
  // Somebody else has her old address now, and keeps it.
  putCustomer(now.records, 'ana', { linkCode: fakeCode('other') });
  expect((await summary()).twice).toBe(0);
});

it('EC-035: counts whoever is there twice also when all data was lost', async () => {
  // An earlier restore brought her old address back, and then the owner made this backup.
  putCustomer(before.records, 'ana');
  putCustomer(before.records, 'ann', { linkCode: fakeCode('ana') });
  putCustomer(before.records, 'bea');
  const sha256 = (text: string) => Promise.resolve(hashOf(text));
  const opened = await openBackup(new Blob([await fakeBackupFile(before)]), sha256);
  if (opened.status !== 'opened') throw new Error(opened.status);
  const services = { backups: now, clock, sha256 };
  const plan = await planRestore(services, opened.backup, () => true);
  const result = await restore(
    services,
    plan!,
    () => true,
    () => {},
  );
  expect(result).toEqual({ status: 'done' });
  const codes = [...now.records]
    .filter(([path]) => path.startsWith('customers/'))
    .map(([, data]) => data['linkCode']);
  expect(codes.toSorted()).toEqual([fakeCode('ana'), fakeCode('ana'), fakeCode('bea')].toSorted());
  expect(summarize(plan!).twice).toBe(1);
  // The same file again says the same.
  expect((await summary()).twice).toBe(1);
});

it('EC-035: a daily limit that does not come back as it was', async () => {
  before.records.set('settings/sending', { dailyLimit: 300 });
  expect(await summary()).not.toHaveProperty('keptLimit');
  now.records.set('settings/sending', { dailyLimit: 50 });
  expect((await summary()).keptLimit).toBe(50);
  // No limit was saved here, so it is 100.
  now.records.delete('settings/sending');
  putCustomer(now.records, 'ana');
  expect((await summary()).keptLimit).toBe(100);
  now.records.set('settings/sending', { dailyLimit: 350 });
  expect(await summary()).not.toHaveProperty('keptLimit');
});

it('EC-035: names the groups and campaigns that need attention', async () => {
  const { records } = before;
  records.set('groups/a', { name: 'Loyal' });
  records.set('groups/b', { name: 'Summer' });
  records.set('groups/c', { name: 'Winter' });
  now.records.set('groups/x', { name: 'loyal' });
  now.records.set('groups/b', { name: 'Best' });
  now.records.set('groups/y', { name: 'Summer' });
  records.set('campaigns/a', fakeDraft(''));
  records.set('campaigns/d', fakeCampaign('Whole', 'running', { pictureCount: 1 }));
  records.set(`campaigns/d/recipients/${fakeId('ana')}`, fakeRecipient('ana', 'sent'));
  records.set('campaigns/d/pictures/1', fakePicture());
  // This backup was made after an earlier restore, which left the picture out.
  records.set('campaigns/b', fakeCampaign('Running', 'running', { pictureCount: 1 }));
  records.set(`campaigns/b/recipients/${fakeId('ana')}`, fakeRecipient('ana', 'sent'));
  const counts = fakeCounts(1, { sent: 1 });
  records.set('campaigns/c', fakeCampaign('Old', 'finished', { counts }));
  const result = await summary();
  expect(result).toMatchObject({
    renamedGroups: [{ name: 'Loyal', newName: 'Loyal (2)' }],
    keptGroups: ['Best'],
    drafts: ['Untitled campaign'],
    cancelled: ['Running', 'Whole'],
    finished: ['Old'],
    withoutRecipients: ['Old'],
    withoutPictures: ['Running'],
  });
});

it('EC-035: every missing address of a link is one change', async () => {
  const link = `unsubscribeLinks/${fakeCode('ana')}`;
  before.records.set(link, { customerIds: ['ana', 'bea', 'cleo'].map(fakeId) });
  expect((await summary()).writes).toBe(1);
  now.records.set(link, { customerIds: [fakeId('ana')] });
  const { writes, tallies } = await summary();
  expect([writes, tallies.links]).toEqual([2, { add: 0, change: 1, same: 0 }]);
});
