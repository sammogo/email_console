import { beforeEach, describe, expect, it } from 'vitest';
import { FakeBackups } from '../../adapters/fakes/fake-backups.ts';
import { FakeClock } from '../../adapters/fakes/fake-clock.ts';
import {
  fakeBackupFile,
  fakeCampaign,
  fakeCode,
  fakeCounts,
  fakeDraft,
  fakeId,
  fakeRecipient,
  hashOf,
  putCustomer,
} from '../../adapters/fakes/fake-records.ts';
import { KINDS, type BackupFile } from './backup.ts';
import { openBackup } from './read-backup.ts';

type File = BackupFile & Record<string, unknown>;
const sha256 = (text: string) => Promise.resolve(hashOf(text));
const openText = (text: string) => openBackup(new Blob([text]), sha256);

let backups: FakeBackups;
let text: string;
beforeEach(async () => {
  backups = new FakeBackups();
  const { records } = backups;
  putCustomer(records, 'ana', { groupIds: ['loyal'] });
  records.set('groups/loyal', { name: 'Loyal' });
  records.set('campaigns/draft', fakeDraft('Draft'));
  const counts = fakeCounts(2, { sent: 2 });
  records.set('campaigns/may', fakeCampaign('May', 'finished', { counts }));
  records.set(`campaigns/may/recipients/${fakeId('ana')}`, fakeRecipient('ana', 'sent'));
  const erased = { email: '', firstName: '', lastName: '', isErased: true };
  const bea = `campaigns/may/recipients/${fakeId('bea')}`;
  records.set(bea, fakeRecipient('bea', 'sent', erased));
  text = await fakeBackupFile(backups);
});
/** The status of the file after somebody changed it. */
const statusAfter = async (change: (file: File) => void) => {
  const file = JSON.parse(text) as File;
  change(file);
  return (await openText(JSON.stringify(file))).status;
};
/** Copies a record of the file, and keeps the number correct. */
const add = ({ records, counts }: File, kind: (typeof KINDS)[number], change: object = {}) => {
  records[kind].push({ ...structuredClone(records[kind][0]!), ...change });
  counts[kind] += 1;
};

it('EC-035: opens a file, with its records and dates as they were', async () => {
  const opened = await openText(text);
  if (opened.status !== 'opened') throw new Error(opened.status);
  expect(opened.backup.createdAt).toEqual(new FakeClock().now());
  const all = Object.values(opened.backup.records).flat();
  expect(new Map(all.map(({ path, data }) => [path, data]))).toEqual(backups.records);
  expect(Object.keys(opened.backup.records)).toEqual([...KINDS]);
});

describe('EC-035 AC-6: refuses', () => {
  it.each([
    ['', 'other-file'],
    ['Hello', 'other-file'],
    ['null', 'other-file'],
    ['[]', 'other-file'],
    ['"email-console"', 'other-file'],
    ['{"app":"other","formatVersion":1}', 'other-file'],
    ['{"formatVersion":1}', 'other-file'],
    ['{"app":"other","a":', 'other-file'],
    ['{"app":"email-console","formatVersion":2}', 'newer-format'],
    ['{"app":"email-console","formatVersion":1.5}', 'damaged'],
    ['{"app":"email-console","formatVersion":0}', 'damaged'],
    ['{"app":"email-console","formatVersion":"2"}', 'damaged'],
    ['{"app":"email-console"}', 'damaged'],
    ['{"app":"email-console","formatVersion":1}', 'damaged'],
    [' { "app" : "email-console", ', 'damaged'],
  ])('%s as "%s"', async (content, status) => {
    expect(await openText(content)).toEqual({ status });
  });

  it('a file that is cut off anywhere', async () => {
    for (let part = 1; part < 20; part++) {
      const { status } = await openText(text.slice(0, Math.floor((text.length * part) / 20)));
      expect(status).toBe('damaged');
    }
  });

  it.each<[string, (file: File) => void]>([
    ['no date', (file) => void Reflect.deleteProperty(file, 'createdAt')],
    ['a date that is text', (file) => Object.assign(file, { createdAt: '2026-01-05' })],
    ['a negative date', (file) => Object.assign(file, { createdAt: { $date: -1 } })],
    ['a date with a part', (file) => Object.assign(file, { createdAt: { $date: 1.5 } })],
    ['a date after 9999', (file) => Object.assign(file, { createdAt: { $date: 8e15 } })],
    ['a date with more', (file) => Object.assign(file, { createdAt: { $date: 1, a: 1 } })],
    ['no numbers', (file) => void Reflect.deleteProperty(file, 'counts')],
    ['no records', (file) => void Reflect.deleteProperty(file, 'records')],
    ['a kind that is missing', ({ records }) => void Reflect.deleteProperty(records, 'erasures')],
    ['one block less', ({ counts }) => void (counts.suppressions += 1)],
    ['one customer less', ({ records }) => void records.customers.pop()],
    ['a record that is null', ({ records }) => Object.assign(records.groups, [null])],
    ['a wrong record', ({ records }) => Object.assign(records.groups[0]!.data, { name: 5 })],
    ['a path outside', ({ records }) => Object.assign(records.groups[0]!, { path: 'senders/a' })],
    ['a group twice', (file) => add(file, 'groups')],
    ['a customer twice', (file) => add(file, 'customers')],
    [
      'the ID of another customer',
      ({ records }) => Object.assign(records.customers[0]!, { path: `customers/${fakeId('bea')}` }),
    ],
    [
      'the ID of another recipient',
      (file) =>
        add(file, 'campaignRecipients', {
          path: `campaigns/may/recipients/${fakeId('cleo')}`,
          data: { ...fakeRecipient('dora', 'sent') },
        }),
    ],
    ...['draft', 'other'].map((id): [string, (file: File) => void] => [
      `a recipient of the campaign "${id}"`,
      (file) =>
        add(file, 'campaignRecipients', { path: `campaigns/${id}/recipients/${fakeId('ana')}` }),
    ]),
    [
      'a picture of a draft',
      ({ records, counts }) => {
        records.campaignPictures.push({ path: 'campaigns/draft/pictures/1', data: {} });
        counts.campaignPictures = 1;
      },
    ],
  ])('%s', async (_name, change) => {
    expect(await statusAfter(change)).toBe('damaged');
  });
});

it('EC-035: a customer who was added again meanwhile can be there with two link codes', async () => {
  const status = await statusAfter((file) => {
    add(file, 'customers');
    Object.assign(file.records.customers[1]!.data, { linkCode: fakeCode('older') });
  });
  expect(status).toBe('opened');
});

it('EC-035: fails when the device cannot read the file', async () => {
  const problem = new Error('Not readable.');
  await expect(openBackup({ text: () => Promise.reject(problem) }, sha256)).rejects.toBe(problem);
});
