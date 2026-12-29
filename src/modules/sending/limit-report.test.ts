/** What the job tells the owner about a limit, in whole runs. The panel reads it with readSender(). */
import { describe, expect, it } from 'vitest';
import { FakeClock } from '../../adapters/fakes/fake-clock.ts';
import { FakeJobDatabase } from '../../adapters/fakes/fake-job-database.ts';
import { newCounts } from '../campaigns/counts.ts';
import { EMPTY_TEMPLATE } from '../templates/templates.ts';
import { DailyLimitError } from './email-sender.ts';
import { JobError } from './job-problem.ts';
import { sendQueue } from './send-queue.ts';
import { readSender } from './sending-account.ts';

const DAY = 24 * 60;

/** Two campaigns with 3 recipients each. "second" was confirmed later, but is found first. */
const setUp = (dailyLimit: unknown) => {
  const clock = new FakeClock();
  const store = new FakeJobDatabase(clock);
  store.put('settings/sending', { dailyLimit });
  store.put('settings/sender', { senderId: 'shop-id' });
  store.put('worker/state', { sentAt: [] });
  const add = (id: string, change: object = {}) => {
    store.put(`campaigns/${id}`, {
      status: 'running',
      confirmedAt: clock.now(),
      template: { ...EMPTY_TEMPLATE, subject: 'Hello', text: 'We have news.' },
      details: { name: 'Shop', address: '1 Main Street', email: 'shop@example.com', phone: '' },
      counts: newCounts(3),
      pictureCount: 0,
      ...change,
    });
    for (const name of ['ana', 'bea', 'cleo']) {
      const person = { email: `${name}@example.com`, firstName: name, lastName: '' };
      const waiting = { linkCode: `code${name}`, status: 'waiting', attempts: 0 };
      store.put(`campaigns/${id}/recipients/${name}`, { ...person, ...waiting });
      store.put(`customers/${name}`, { ...person, linkCode: waiting.linkCode });
    }
  };
  add('zinnia');
  clock.advanceMinutes(1);
  add('aster');
  const run = ({ id = 'shop-id', send = () => {}, emailsLeft = () => 1000 } = {}) =>
    sendQueue({
      database: store,
      gmail: { send, emailsLeft },
      clock,
      siteAddress: 'https://shop.example.com',
      account: { id, email: 'shop@example.com' },
    });
  const saved = (id = 'shop-id') => store.data(`senders/${id}`)!;
  const report = (id = 'shop-id') => readSender(id, saved(id)).limitReached;
  const inMinutes = (minutes: number) => new Date(clock.now().getTime() + minutes * 60_000);
  return { clock, store, add, run, saved, report, inMinutes };
};

describe('EC-031 AC-6: the report of the daily limit', () => {
  it('says until when, and what is left of each campaign in the order of sending', () => {
    const { clock, run, report, saved, inMinutes } = setUp(2);
    const until = inMinutes(DAY);
    expect(run()).toEqual({ sent: 2 });
    const queue = [
      { campaignId: 'zinnia', emails: 1 },
      { campaignId: 'aster', emails: 3 },
    ];
    expect(report()).toEqual({ until, queue });
    clock.advanceMinutes(10);
    expect(run()).toEqual({ sent: 0 });
    // The time does not move with each run.
    expect(report()).toEqual({ until, queue });
    // The last email of a run counts up to 6 minutes longer.
    clock.advanceMinutes(DAY - 10 + 6);
    expect(run()).toEqual({ sent: 2 });
    expect(report()!.queue).toEqual([{ campaignId: 'aster', emails: 2 }]);
    clock.advanceMinutes(DAY + 6);
    expect(run()).toEqual({ sent: 2 });
    // Nobody is waiting, so the owner needs no message. The old one is gone.
    expect(report()).toBeUndefined();
    expect(saved()['limitReached']).toBeNull();
  });

  it('is not there when no limit was reached', () => {
    const { run, saved } = setUp(100);
    expect(run()).toEqual({ sent: 6 });
    expect(Object.keys(saved())).toEqual(['email', 'lastRunAt', 'emailsLeft']);
  });

  it('is also there when Gmail refuses an email because of its own limit', () => {
    const { run, report, inMinutes } = setUp(100);
    const send = () => {
      throw new DailyLimitError();
    };
    expect(run({ send })).toEqual({ sent: 0 });
    expect(report()).toEqual({
      until: inMinutes(DAY),
      queue: [
        { campaignId: 'zinnia', emails: 3 },
        { campaignId: 'aster', emails: 3 },
      ],
    });
  });

  it('leaves out a campaign with a problem, because it uses up nothing', () => {
    const { add, run, report } = setUp(2);
    add('zinnia', { problem: 'damaged-pictures', pictureCount: 1 });
    expect(run()).toEqual({ sent: 2 });
    expect(report()!.queue).toEqual([{ campaignId: 'aster', emails: 1 }]);
  });

  it('leaves out a campaign whose picture turns out to be damaged in the same run', () => {
    const { add, run, report, store } = setUp(2);
    // It comes first, and the picture that the owner confirmed is not there.
    add('zinnia', { pictureCount: 1, confirmedAt: new Date(0) });
    expect(() => run()).toThrow(new JobError('damaged-pictures'));
    expect(store.data('campaigns/zinnia')).toMatchObject({ problem: 'damaged-pictures' });
    expect(report()!.queue).toEqual([{ campaignId: 'aster', emails: 1 }]);
  });

  it('says nothing from an account that is not chosen, or with a damaged limit', () => {
    const other = setUp(2);
    other.run();
    other.run({ id: 'other-id' });
    expect(other.saved('other-id')).not.toHaveProperty('limitReached');
    const damaged = setUp('2');
    expect(() => damaged.run()).toThrow(new JobError('damaged-limit'));
    expect(damaged.saved()).not.toHaveProperty('limitReached');
  });
});
