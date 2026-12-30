/**
 * EC-036: what a campaign to the whole customer list costs, from the first run of the job to the last.
 *
 * Counted as Firestore bills it: each record that a search finds is a read, a search that finds
 * nothing is one read, and asking for a record by its path is one read, also when it is missing. Each
 * record that a save changes or deletes is a write.
 */
import { describe, expect, it } from 'vitest';
import { runOnTimer } from '../../../harness/lib/worker-simulator.ts';
import { FakeClock } from '../../adapters/fakes/fake-clock.ts';
import { FakeGmail } from '../../adapters/fakes/fake-gmail.ts';
import { FakeJobDatabase } from '../../adapters/fakes/fake-job-database.ts';
import { newCounts } from '../campaigns/counts.ts';
import { EMPTY_TEMPLATE } from '../templates/templates.ts';
import type { EmailMessage } from './email-sender.ts';
import { sendQueue } from './send-queue.ts';

const CUSTOMERS = 1413;
const DAILY_LIMIT = 100;
const MAX_A_DAY = 5000;
/** The trigger that the owner adds in EC-038. */
const EVERY_MINUTES = 10;
const RUNS_A_DAY = (24 * 60) / EVERY_MINUTES;
/** A place becomes free just after the run 24 hours later, so the next one uses it again. */
const RUNS_UNTIL_FREE = RUNS_A_DAY + 1;
/** How long Gmail and the database take for one email. */
const MINUTES_PER_EMAIL = 2 / 60;
const ACCOUNT = { id: 'shop-id', email: 'shop@example.com' };

interface Cost {
  reads: number;
  writes: number;
  sent: number;
}

/**
 * Plays these days of the campaign, and returns the cost of each run. `sentBefore` tells how many
 * minutes ago the emails of an earlier campaign were sent.
 */
function play(forDays: number, sentBefore: number[], pictureCount = 0) {
  const clock = new FakeClock();
  const store = new FakeJobDatabase(clock);
  const gmail = new FakeGmail(clock, DAILY_LIMIT);
  store.put('settings/sending', { dailyLimit: DAILY_LIMIT });
  store.put('settings/sender', { senderId: ACCOUNT.id });
  const sentAt = sentBefore.map((ago) => new Date(clock.now().getTime() - ago * 60_000));
  store.put('worker/state', { sentAt });
  store.put('campaigns/one', {
    ...{ status: 'running', confirmedAt: clock.now(), pictureCount },
    template: { ...EMPTY_TEMPLATE, subject: 'Hello', text: 'Hi {{firstName}}, we have news.' },
    details: { name: 'Shop', address: '1 Main Street', email: ACCOUNT.email, phone: '' },
    counts: newCounts(CUSTOMERS),
  });
  for (let number = 1; number <= pictureCount; number++) {
    const picture = { type: 'image/jpeg', data: new Uint8Array([1]), width: 1, height: 1 };
    store.put(`campaigns/one/pictures/${number}`, { ...picture, alt: 'A rose', position: 'above' });
  }
  for (let index = 0; index < CUSTOMERS; index++) {
    const id = `c${1000 + index}`;
    const person = { email: `${id}@example.com`, firstName: id, lastName: '', linkCode: id };
    store.put(`customers/${id}`, person);
    store.put(`campaigns/one/recipients/${id}`, { ...person, status: 'waiting', attempts: 0 });
  }

  const send = (message: EmailMessage) => {
    gmail.send(message);
    clock.advanceMinutes(MINUTES_PER_EMAIL);
  };
  const costs: Cost[] = [];
  const job = () => {
    const { reads, writes } = store;
    const { sent } = sendQueue({
      ...{ database: store, clock, siteAddress: 'https://shop.example.com', account: ACCOUNT },
      gmail: { send, emailsLeft: () => gmail.emailsLeft() },
    });
    costs.push({ reads: store.reads - reads, writes: store.writes - writes, sent });
  };
  // A long run does not move the next one, as with the real timer. Otherwise a day had fewer runs.
  let next = clock.now().getTime();
  const timer = {
    advanceMinutes: (minutes: number) => {
      next += minutes * 60_000;
      clock.advanceMinutes((next - clock.now().getTime()) / 60_000);
    },
  };
  const result = runOnTimer(job, timer, { everyMinutes: EVERY_MINUTES, forDays });
  expect(result).toEqual({ runs: forDays * RUNS_A_DAY, errors: [] });
  const sent = gmail.sent.length;
  // Nobody got two emails, and each one is counted.
  expect(new Set(gmail.sent.map(({ to }) => to)).size).toBe(sent);
  const campaign = store.data('campaigns/one')!;
  expect(campaign['counts']).toEqual({ ...newCounts(CUSTOMERS), sent });
  return { costs, sent, status: campaign['status'] };
}

/** The most in any 24 hours, because nobody has to know when the day of Firestore starts. */
function busiestDay(costs: Cost[]): Cost {
  const most = { reads: 0, writes: 0, sent: 0 };
  for (let start = 0; start + RUNS_A_DAY <= costs.length; start++) {
    const day = costs.slice(start, start + RUNS_A_DAY);
    for (const kind of ['reads', 'writes', 'sent'] as const) {
      const total = day.reduce((sum, cost) => sum + cost[kind], 0);
      most[kind] = Math.max(most[kind], total);
    }
  }
  return most;
}

/**
 * Counted by hand from the steps of the job. Every run looks for requests, for whom an earlier run
 * left behind, for deleted customers, for campaigns, for who is "sending" and for tests (6), and reads
 * the limit, its state and the chosen account (3).
 */
const START = 6 + 3;
/** It also looks at the last recipient of the run before, and reads its own report. */
const RUN_AT_LIMIT = START + 1 + 1;
/** One search for new requests, 5 records for the check, and the campaign right before Gmail. */
const EMAIL = 1 + 5 + 1;
const SEARCH = 20;

describe('EC-036: a campaign to 1,413 customers at 100 emails a day', () => {
  it('AC-6: the busiest day costs at most 5,000 reads and 5,000 writes', () => {
    const { costs, sent, status } = play(15, []);
    expect([sent, status]).toEqual([CUSTOMERS, 'finished']);
    const busiest = busiestDay(costs);
    expect(busiest.sent).toBe(DAILY_LIMIT);
    expect(busiest.reads).toBeLessThanOrEqual(MAX_A_DAY);
    expect(busiest.writes).toBeLessThanOrEqual(MAX_A_DAY);

    // One run sends all 100 after 5 searches. It removes the old limit from its report, so it reads
    // the report again at the end. All other runs of the day find the limit reached.
    const sending = RUN_AT_LIMIT + 5 * SEARCH + 100 * EMAIL + 1;
    expect(busiest.reads).toBe(sending + (RUNS_A_DAY - 1) * RUN_AT_LIMIT);
    // 4 for each email, the removed limit, and the report of each run.
    expect(busiest.writes).toBe(4 * 100 + 1 + RUNS_A_DAY);
    // The runs after the last email find nothing to do: 5 steps without the search for "sending",
    // the last recipient, whom `worker/state` still names, and the own report.
    expect(costs.at(-1)).toEqual({ reads: 5 + 1 + 1, writes: 1, sent: 0 });
  });

  it.each([0, 3])('AC-6: also when 100 runs send one email each, with %i pictures', (pictures) => {
    // The places become free one by one. Every run that sends searches for 20 who wait, and reads the
    // pictures again. So without problems, no other way costs more.
    const places = Array.from({ length: DAILY_LIMIT }, (_, index) => index * 14.4);
    const { costs, status } = play(3, places, pictures);
    expect(status).toBe('running');
    const sent = costs.map((cost) => cost.sent);
    expect(Math.max(...sent)).toBe(1);
    // Every place is used again after the same time. So all days are alike, and 3 of them are enough.
    expect(sent.slice(RUNS_UNTIL_FREE)).toEqual(sent.slice(0, -RUNS_UNTIL_FREE));
    const busiest = busiestDay(costs);
    expect(busiest.sent).toBe(DAILY_LIMIT);
    expect(busiest.reads).toBeLessThanOrEqual(MAX_A_DAY);
    expect(busiest.writes).toBeLessThanOrEqual(MAX_A_DAY);

    const sending = RUN_AT_LIMIT + SEARCH + pictures + EMAIL + 1;
    expect(busiest.reads).toBe(100 * sending + (RUNS_A_DAY - 100) * RUN_AT_LIMIT);
    expect(busiest.writes).toBe(100 * (4 + 1) + RUNS_A_DAY);
  });
});
