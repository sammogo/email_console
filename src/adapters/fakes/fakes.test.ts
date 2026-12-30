import { describe, expect, it, vi } from 'vitest';
import { EMPTY_DRAFT } from '../../modules/campaigns/drafts.ts';
import { DailyLimitError, TemporarySendError } from '../../modules/sending/email-sender.ts';
import type { NewTestEmail } from '../../modules/sending/test-email.ts';
import { FakeAppsScript } from './fake-apps-script.ts';
import { FakeBackups } from './fake-backups.ts';
import { fakeBackupFile } from './fake-records.ts';
import { FakeCampaigns } from './fake-campaigns.ts';
import { FakeClock } from './fake-clock.ts';
import { FakeGmail } from './fake-gmail.ts';
import { FakeJobDatabase } from './fake-job-database.ts';
import { FakeTestEmails } from './fake-test-emails.ts';

const email = {
  to: 'ana@example.com',
  senderName: 'Example Shop',
  subject: 'Hello',
  html: '<p>Hi Ana</p>',
  text: 'Hi Ana',
};

describe('FakeClock', () => {
  it('moves only when told to', () => {
    const clock = new FakeClock();
    expect(clock.now().toISOString()).toBe('2026-01-05T09:00:00.000Z');
    clock.advanceMinutes(90);
    expect(clock.now().toISOString()).toBe('2026-01-05T10:30:00.000Z');
  });
});

describe('FakeCampaigns', () => {
  it('EC-024: refuses what the database refuses', async () => {
    const campaigns = new FakeCampaigns();
    const created = { createdBy: 'owner@example.com', createdAt: new Date(0) };
    const draft = { ...EMPTY_DRAFT, ...created, id: 'one' };
    expect([campaigns.recipients('one'), campaigns.pictures('one')]).toEqual([[], []]);
    await campaigns.addDraft(draft);
    expect(await campaigns.startAttempt('one', 'a', () => true)).toBe('started');
    await expect(campaigns.addDraft(draft)).rejects.toThrow();
    // Together with the campaign, these are 501 writes.
    const remove = Array.from({ length: 500 }, (_, index) => `${index}`);
    const change = (ids: string[]) =>
      campaigns.changeRecipients('one', 'a', { save: [], remove: ids });
    await expect(change(remove)).rejects.toThrow();
    expect(await change(remove.slice(1))).toBe(true);
  });
});

describe('FakeBackups', () => {
  it('EC-034: leaves out a record without the field of the order, as Firestore does', async () => {
    const backups = new FakeBackups();
    backups.records.set('customers/a', { linkCode: '2' });
    backups.records.set('customers/b', {});
    backups.records.set('customers/c', { linkCode: '1' });
    const pathsOf = async (order: { orderBy?: string }) =>
      (await backups.readPage({ collection: 'customers', limit: 9, ...order })).map(
        ({ path }) => path,
      );
    expect(await pathsOf({ orderBy: 'linkCode' })).toEqual(['customers/c', 'customers/a']);
    expect(await pathsOf({})).toEqual(['customers/a', 'customers/b', 'customers/c']);
    // Counting has no order, so it counts all of them.
    expect(await backups.count('customers')).toBe(3);
  });

  it('EC-035: saves a step completely or not at all, as Firestore does', async () => {
    const backups = new FakeBackups();
    const saveMany = (count: number) =>
      backups.change((step) => {
        for (let index = 0; index < count; index++) step.save(`groups/${index}`, {});
        return Promise.resolve();
      });
    await expect(saveMany(501)).rejects.toThrow('at most 500');
    expect(backups.records.size).toBe(0);
    await saveMany(500);
    expect(backups.records.size).toBe(500);
    const readLate = backups.change((step) => {
      step.remove('groups/1');
      return step.read('groups/1');
    });
    await expect(readLate).rejects.toThrow('read everything before');
    expect(backups.records.size).toBe(500);
  });
});

it('EC-035: a backup file of unusable data is an error', async () => {
  const backups = new FakeBackups();
  backups.count = () => Promise.resolve(40_000);
  await expect(fakeBackupFile(backups)).rejects.toThrow('The backup is "too-large".');
});

describe('FakeTestEmails', () => {
  it('EC-030: tells only who watches the changed test', async () => {
    const testEmails = new FakeTestEmails();
    const test = { status: 'waiting' } as NewTestEmail;
    const seen: unknown[] = [];
    for (const content of ['a', 'b']) {
      const id = await testEmails.request(content, test, []);
      testEmails.watch(id, ({ status }) => seen.push([id, status]), vi.fn());
    }
    testEmails.change('a-1', { status: 'sent' });
    expect(seen).toEqual([
      ['a-1', 'waiting'],
      ['b-1', 'waiting'],
      ['a-1', 'sent'],
    ]);
  });
});

describe('FakeAppsScript', () => {
  it('EC-044: accepts only bytes as Apps Script has them', () => {
    const { Utilities } = new FakeAppsScript();
    expect(Utilities.base64Decode('AX+A/w==')).toEqual([1, 127, -128, -1]);
    expect(() => Utilities.base64Decode('A?')).toThrow('Could not decode string.');
    const blob = (data: unknown) => Utilities.newBlob(data as number[], 'image/jpeg', 'one');
    expect(blob([-128, 127]).getBytes()).toEqual([-128, 127]);
    for (const data of [[128], [-129], [0.5], new Uint8Array([1])]) {
      expect(() => blob(data)).toThrow('Cannot convert to Byte[].');
    }
  });
});

describe('EC-043: the SHA-256 of FakeAppsScript', () => {
  const { computeDigest, DigestAlgorithm, Charset } = new FakeAppsScript().Utilities;

  it('gives bytes from -128 to 127, as Apps Script does', () => {
    // The known SHA-256 value of "abc" starts with ba7816bf.
    const bytes = computeDigest(DigestAlgorithm.SHA_256, 'abc', Charset.UTF_8);
    expect(bytes.slice(0, 4)).toEqual([0xba - 256, 0x78, 0x16, 0xbf - 256]);
    expect(bytes).toHaveLength(32);
  });

  it('refuses another algorithm or charset', () => {
    const problem = 'The parameters do not match.';
    expect(() => computeDigest('MD5', 'abc', Charset.UTF_8)).toThrow(problem);
    expect(() => computeDigest(DigestAlgorithm.SHA_256, 'abc', undefined)).toThrow(problem);
  });
});

describe('FakeJobDatabase', () => {
  const waiting = { collection: 'a/b/c', field: 'status', is: 'waiting', limit: 2 };

  it('EC-027: finds only matching records of one collection, and counts what it reads', () => {
    const database = new FakeJobDatabase(new FakeClock());
    expect(database.find(waiting)).toEqual([]);
    for (const path of ['a/b/c/3', 'a/b/c/2', 'a/b/c/1', 'a/b', 'a/b/c/0/d/1']) {
      database.put(path, { status: path === 'a/b/c/1' ? 'sent' : 'waiting' });
    }
    expect(database.find(waiting).map(({ path }) => path)).toEqual(['a/b/c/2', 'a/b/c/3']);
    expect(database.find({ ...waiting, limit: 1 })).toHaveLength(1);
    expect(database.read(['a/b/c/9', 'a/b'])).toMatchObject([undefined, { path: 'a/b' }]);
    expect(database.reads).toBe(1 + 2 + 1 + 2);
    expect(database.list('a/b/c')).toEqual([
      { status: 'sent' },
      { status: 'waiting' },
      { status: 'waiting' },
    ]);
    database.remove('a/b/c/3');
    expect(database.read(['a/b/c/3'])).toEqual([undefined]);
    expect(database.list('a/b/c')).toEqual([{ status: 'sent' }, { status: 'waiting' }]);
  });

  it('EC-028: finds a time and everything later, and no other kind of value', () => {
    const database = new FakeJobDatabase(new FakeClock());
    [new Date(999), new Date(1000), new Date(1001), 1002, 'later'].forEach((at, index) =>
      database.put(`a/${index}`, { at }),
    );
    const query = { collection: 'a', field: 'at', from: new Date(1000), limit: 9 };
    expect(database.find(query).map(({ path }) => path)).toEqual(['a/1', 'a/2']);
  });

  it('EC-045: finds the next page, with or without a condition', () => {
    const database = new FakeJobDatabase(new FakeClock());
    for (const id of [3, 1, 4, 2]) database.put(`a/${id}`, { isOdd: id % 2 === 1 });
    const page = { collection: 'a', limit: 2 };
    const pathsAfter = (after: string) => database.find({ ...page, after }).map(({ path }) => path);
    expect(['', 'a/2', 'a/4'].map(pathsAfter)).toEqual([['a/1', 'a/2'], ['a/3', 'a/4'], []]);
    const odd = database.find({ ...page, field: 'isOdd', is: true, after: 'a/1' });
    expect(odd.map(({ path }) => path)).toEqual(['a/3']);
  });

  it('EC-027: saves all changes or none, and only with the right times', () => {
    const database = new FakeJobDatabase(new FakeClock());
    const one = { path: 'a/1', updateTime: undefined, data: { x: 1, y: 1 } };
    const first = database.save([one]);
    const [saved] = database.read(['a/1']);
    expect(first).toEqual({ status: 'saved', updateTimes: [saved!.updateTime] });
    expect(database.save([{ ...one, path: 'a/2' }, one])).toEqual({ status: 'changed' });
    expect(database.data('a/2')).toBeUndefined();
    // The time is new, although the clock did not move.
    const change = { ...saved!, data: { y: 2 } };
    expect(database.save([change]).status).toBe('saved');
    expect(database.save([change])).toEqual({ status: 'changed' });
    expect(database.data('a/1')).toEqual({ x: 1, y: 2 });
    expect(database.writes).toBe(2);
  });

  it('EC-036: gives copies, so that nobody changes a saved record by accident', () => {
    const database = new FakeJobDatabase(new FakeClock());
    const record = () => ({
      ...{ none: null, missing: undefined, yes: true, count: 1, text: 'a' },
      ...{ at: new Date(5), bytes: new Uint8Array([1, 255]), list: [new Date(6), { x: [1] }] },
      parts: { inner: { y: 2 } },
    });
    const change = (one: Record<string, unknown>) => {
      const { at, bytes, list, parts } = one as ReturnType<typeof record>;
      at.setTime(0);
      bytes[0] = 9;
      (list[0] as Date).setTime(0);
      (list[1] as { x: number[] }).x.push(2);
      parts.inner.y = 3;
    };
    const given = record();
    database.put('a/1', given);
    change(given);
    expect(database.data('a/1')).toStrictEqual(record());
    change(database.data('a/1')!);
    change(database.list('a')[0]!);
    change(database.read(['a/1'])[0]!.data);
    change(database.find({ collection: 'a', after: '', limit: 1 })[0]!.data);
    expect(database.data('a/1')).toStrictEqual(record());
    // As before, a value that cannot be copied is refused.
    expect(() => database.put('a/2', { work: () => 1 })).toThrow('could not be cloned');
  });

  it('EC-030: deletes records only together with the changes', () => {
    const database = new FakeJobDatabase(new FakeClock());
    database.put('a/1', { x: 1 });
    database.put('a/2', { x: 2 });
    const change = { path: 'a/1', updateTime: 'old', data: { x: 3 } };
    expect(database.save([change], ['a/2', 'a/9'])).toEqual({ status: 'changed' });
    expect(database.data('a/2')).toEqual({ x: 2 });
    expect(database.writes).toBe(0);
    const { updateTime } = database.read(['a/1'])[0]!;
    expect(database.save([{ ...change, updateTime }], ['a/2', 'a/9'])).toMatchObject({
      status: 'saved',
      updateTimes: [expect.any(String)],
    });
    expect(database.list('a')).toEqual([{ x: 3 }]);
    // EC-036: each deleted record counts too, also one that was already gone.
    expect(database.writes).toBe(3);
  });

  it('EC-027: can fail before a step, and lose its answer', () => {
    const database = new FakeJobDatabase(new FakeClock());
    const steps: unknown[] = [];
    let failAt = 'before';
    const run = database.connect(({ kind, paths }, moment) => {
      steps.push([kind, paths, moment]);
      if (kind === 'save' && moment === failAt) throw new Error('Stopped');
    });
    const save = () => run.save([{ path: 'a/1', updateTime: undefined, data: { x: 1 } }]);
    expect(save).toThrow('Stopped');
    expect(database.data('a/1')).toBeUndefined();
    failAt = 'after';
    expect(save).toThrow('Stopped');
    expect(database.data('a/1')).toEqual({ x: 1 });
    run.read(['a/1']);
    run.find({ ...waiting, collection: 'a' });
    expect(steps).toEqual([
      ['save', ['a/1'], 'before'],
      ['save', ['a/1'], 'before'],
      ['save', ['a/1'], 'after'],
      ['read', ['a/1'], 'before'],
      ['read', ['a/1'], 'after'],
      ['find', ['a'], 'before'],
      ['find', ['a'], 'after'],
    ]);
  });
});

describe('FakeGmail', () => {
  it('records a complete email as it is', () => {
    const clock = new FakeClock();
    const gmail = new FakeGmail(clock);
    gmail.send(email);
    expect(gmail.sent).toEqual([{ ...email, at: clock.now() }]);
  });

  it('EC-041: records the pictures of an email', () => {
    const clock = new FakeClock();
    const gmail = new FakeGmail(clock);
    const picture = {
      name: 'picture1',
      type: 'image/jpeg' as const,
      data: new Uint8Array([1, 2]),
    };
    gmail.send({ ...email, pictures: [picture] });
    expect(gmail.sent).toEqual([{ ...email, pictures: [picture], at: clock.now() }]);
  });

  it('records empty texts for a missing sender name and plain text', () => {
    const clock = new FakeClock();
    const gmail = new FakeGmail(clock);
    const short = { to: 'ana@example.com', subject: 'Hello', html: '<p>Hi Ana</p>' };
    gmail.send(short);
    expect(gmail.sent).toEqual([{ ...short, senderName: '', text: '', at: clock.now() }]);
  });

  it('stops at the daily limit until 24 hours have passed', () => {
    const clock = new FakeClock();
    const gmail = new FakeGmail(clock, 2);
    gmail.send(email);
    gmail.send(email);
    clock.advanceMinutes(24 * 60 - 1);
    expect(gmail.emailsLeft()).toBe(0);
    expect(() => gmail.send(email)).toThrow(DailyLimitError);
    clock.advanceMinutes(1);
    expect(gmail.emailsLeft()).toBe(2);
    gmail.send(email);
    expect(gmail.sent).toHaveLength(3);
  });

  it('fails once without sending', () => {
    const gmail = new FakeGmail(new FakeClock());
    gmail.failOnce();
    expect(() => gmail.send(email)).toThrow(TemporarySendError);
    expect(gmail.sent).toHaveLength(0);
    gmail.send(email);
    expect(gmail.sent).toHaveLength(1);
  });

  it('can crash after the email was sent', () => {
    const gmail = new FakeGmail(new FakeClock());
    gmail.crashAfterNextSend();
    expect(() => gmail.send(email)).toThrow('The program stopped after sending.');
    expect(gmail.sent).toHaveLength(1);
  });
});
