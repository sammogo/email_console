/** EC-035 AC-6: a file that somebody put together by hand is refused completely, or not at all. */
import { beforeEach, describe, expect, it } from 'vitest';
import { FakeBackups } from '../../adapters/fakes/fake-backups.ts';
import { FakeClock } from '../../adapters/fakes/fake-clock.ts';
import {
  FAKE_DATE,
  fakeBackupFile,
  fakeCampaign,
  fakeCode,
  fakeCounts,
  fakeDraft,
  fakeId,
  fakePicture,
  fakeRecipient,
  fakeTemplate,
  hashOf,
  putCustomer,
} from '../../adapters/fakes/fake-records.ts';
import { KINDS, type BackupFile, type BackupKind } from './backup.ts';
import { planRestore } from './plan-restore.ts';
import { openBackup } from './read-backup.ts';
import { restore } from './restore.ts';

const sha256 = (text: string) => Promise.resolve(hashOf(text));
const ANA = fakeId('ana');
const CODE = fakeCode('ana');

let text: string;
beforeEach(async () => {
  const backups = new FakeBackups();
  const { records } = backups;
  putCustomer(records, 'ana');
  records.set('groups/loyal', { name: 'Loyal' });
  records.set('templates/spring', fakeTemplate('Spring'));
  records.set('templates/spring/pictures/1', fakePicture());
  const counts = fakeCounts(1, { sent: 1 });
  records.set('campaigns/may', fakeCampaign('May', 'finished', { counts }));
  records.set(`campaigns/may/recipients/${ANA}`, fakeRecipient('ana', 'sent'));
  records.set('campaigns/may/pictures/1', fakePicture());
  records.set('settings/sending', { dailyLimit: 70 });
  records.set(`suppressions/${ANA}`, { unsubscribedAt: FAKE_DATE, unsubscribedVia: 'owner' });
  records.set(`unsubscribes/${CODE}`, { at: FAKE_DATE, applied: true });
  records.set(`movedAddresses/${fakeId('old')}`, { linkCode: CODE });
  records.set(`erasures/${CODE}`, { customerId: ANA, requestedAt: FAKE_DATE, done: true });
  text = await fakeBackupFile(backups);
});

/**
 * Restores the file after somebody changed it, as the panel does. Returns what the owner sees, and
 * how many steps saved something.
 */
const restoreAfter = async (change: (file: BackupFile) => string | void) => {
  const file = JSON.parse(text) as BackupFile;
  const content = change(file) ?? JSON.stringify(file);
  const now = new FakeBackups();
  const services = { backups: now, clock: new FakeClock(), sha256 };
  const opened = await openBackup(new Blob([content]), sha256);
  if (opened.status !== 'opened') return { status: opened.status, saved: now.saved.length };
  const always = () => true;
  const plan = await planRestore(services, opened.backup, always);
  const { status } = await restore(services, plan!, always, () => {});
  return { status, saved: now.saved.length };
};
const REFUSED = { status: 'damaged', saved: 0 };

it('EC-035: the file without a change is restored', async () => {
  expect(await restoreAfter(() => {})).toMatchObject({ status: 'done' });
});

describe('EC-035 AC-6: nothing is saved of a file', () => {
  it.each(KINDS)('whose path of one of the %s is a list', async (kind: BackupKind) => {
    const outcome = await restoreAfter(({ records }) => {
      const [first] = records[kind];
      Object.assign(first!, { path: [first!.path] });
    });
    expect(outcome).toEqual(REFUSED);
  });

  it.each([5, null, {}, '', `customers/${ANA}/`, `customers//${ANA}`, `customers/../${ANA}`])(
    'whose path is %j',
    async (path) => {
      const outcome = await restoreAfter(({ records }) => {
        Object.assign(records.customers[0]!, { path });
      });
      expect(outcome).toEqual(REFUSED);
    },
  );

  it.each([
    ['over 100 KB', '/9j/'.padEnd(136_536, 'A')],
    ['a PNG', 'iVBORw0KGgo='],
  ])('EC-046 AC-5: with a picture that is %s', async (_name, $bytes) => {
    for (const kind of ['templatePictures', 'campaignPictures'] as const) {
      const outcome = await restoreAfter(({ records }) => {
        Object.assign(records[kind][0]!.data, { data: { $bytes } });
      });
      expect(outcome, kind).toEqual(REFUSED);
    }
  });

  it.each([
    ['template', 'templatePictures', 'templates/other/pictures/1'],
    ['campaign', 'campaignPictures', 'campaigns/spring/pictures/1'],
  ] as const)(
    'EC-046 AC-5: with a picture of a %s that it does not have',
    async (_name, kind, path) => {
      const outcome = await restoreAfter(({ records }) => {
        Object.assign(records[kind][0]!, { path });
      });
      expect(outcome).toEqual(REFUSED);
    },
  );

  it.each(KINDS)('with "__proto__" or "constructor" in one of the %s', async (kind) => {
    for (const name of ['__proto__', 'constructor']) {
      const outcome = await restoreAfter((file) => {
        Object.assign(file.records[kind][0]!.data, { mark: 1 });
        return JSON.stringify(file).replace('"mark":1', `"${name}":{"status":"running"}`);
      });
      expect(outcome, name).toEqual(REFUSED);
    }
  });

  it('with an address in capitals, because a block would not be found', async () => {
    const outcome = await restoreAfter(({ records }) => {
      Object.assign(records.customers[0]!.data, { email: 'Ana@Example.com' });
    });
    expect(outcome).toEqual(REFUSED);
  });

  it('that adds the accounts, the approved people or the state of the job', async () => {
    for (const path of ['allowedUsers/me@example.com', 'settings/sender', 'worker/state']) {
      const outcome = await restoreAfter(({ records, counts }) => {
        records.settings.push({ path, data: {} });
        counts.settings += 1;
      });
      expect(outcome, path).toEqual(REFUSED);
    }
  });
});

describe('EC-035 AC-6: refuses without an error', () => {
  const deep = '{"a":'.repeat(50_000) + '1' + '}'.repeat(50_000);
  it.each([
    ['a path with a new line', `"customers/${ANA}"`, `"customers/${ANA}\\n"`],
    ['a path that imitates a text', `"customers/${ANA}"`, '{"length":3,"toString":1}'],
    ['a record that is a date', '{"path":"groups/loyal"', '{"$date":1},{"path":"groups/loyal"'],
    ['half a letter in an address', '"ana@example.com"', '"ana\\ud800@example.com"'],
    ['fields that are very deep', '{"dailyLimit":70}', deep],
    ['a list of counts', '"counts":{', '"counts":[],"other":{'],
    ['a list of lists', '"records":{', '"records":[[]],"other":{'],
    ['a list that is an object', '"groups":[', '"groups":{"length":1},"other":['],
    ['a version that is a text', '"formatVersion":1', '"formatVersion":"2"'],
    ['a version that is a fraction', '"formatVersion":1', '"formatVersion":1.5'],
    ['a date after the last one', `{"$date":${FAKE_DATE.getTime()}}`, '{"$date":1e300}'],
    ['a date before the first one', `{"$date":${FAKE_DATE.getTime()}}`, '{"$date":-1}'],
  ])('%s', async (_name, from, to) => {
    expect(text).toContain(from);
    expect(await restoreAfter(() => text.replace(from, () => to))).toEqual(REFUSED);
  });
});

it('EC-035: accepts everything unusual that the app can save', async () => {
  const backups = new FakeBackups();
  const { records } = backups;
  const long = '🌷'.repeat(50);
  // This capital letter becomes two characters.
  const names = { firstName: 'İ'.repeat(100), firstNameLower: 'i̇'.repeat(100) };
  putCustomer(records, 'ana', { ...names, lastName: '', lastNameLower: '', groupIds: [] });
  putCustomer(records, 'bea', { neutralGreeting: true, groupIds: ['deleted-group'] });
  records.set('groups/g', { name: '"<b>' });
  records.set('templates/t', fakeTemplate(long, { text: '\u0000\n"\\__proto__' }));
  records.set('campaigns/draft', fakeDraft('', { templateId: '' }));
  const { template, details, counts, pictureCount, confirmedBy, confirmedAt, ...preparing } =
    fakeCampaign('Preparing', 'preparing', { progressAt: FAKE_DATE });
  expect([template, details, counts, pictureCount, confirmedBy, confirmedAt]).toHaveLength(6);
  records.set('campaigns/preparing', preparing);
  records.set('campaigns/paused', fakeCampaign('Paused', 'paused', { problem: null }));
  const problem = 'damaged-pictures';
  records.set('campaigns/running', fakeCampaign('Running', 'running', { problem }));
  const change = { sendingAt: FAKE_DATE, senderId: 'shop', neutralGreeting: true };
  const erased = { email: '', firstName: '', lastName: '', isErased: true };
  const entries = [
    fakeRecipient('ana', 'sending', change),
    fakeRecipient('bea', 'skipped', { ...change, ...erased, reason: 'customer-deleted' }),
  ];
  for (const [index, name] of ['ana', 'bea'].entries()) {
    records.set(`campaigns/running/recipients/${fakeId(name)}`, entries[index]!);
  }
  records.set(`erasures/${CODE}`, {
    ...{ customerId: ANA, requestedAt: FAKE_DATE, done: false },
    ...{ after: `campaigns/running/recipients/${ANA}`, isListed: false },
    left: ['testEmails', 'campaigns/running'],
  });
  records.set(`suppressions/${ANA}`, { bouncedAt: FAKE_DATE });
  text = await fakeBackupFile(backups);
  expect(await restoreAfter(() => {})).toMatchObject({ status: 'done' });
});

it('EC-035 AC-6: other lists in the file are never saved', async () => {
  const outcome = await restoreAfter((file) => {
    Object.assign(file.records, { senders: [{ path: 'senders/one', data: {} }] });
  });
  const same = await restoreAfter(() => {});
  expect(outcome).toEqual(same);
});
