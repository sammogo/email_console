import { describe, expect, it } from 'vitest';
import { EMPTY_DRAFT } from '../../modules/campaigns/drafts.ts';
import { DailyLimitError, TemporarySendError } from '../../modules/sending/email-sender.ts';
import { FakeAppsScript } from './fake-apps-script.ts';
import { FakeCampaigns } from './fake-campaigns.ts';
import { FakeClock } from './fake-clock.ts';
import { FakeGmail } from './fake-gmail.ts';
import { FakeJobDatabase } from './fake-job-database.ts';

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
