/** Three copies of the job in two accounts, with any mix of changes, crashes and lost answers. */
import { describe, expect, it } from 'vitest';
import { FakeClock } from '../../adapters/fakes/fake-clock.ts';
import { FakeJobDatabase } from '../../adapters/fakes/fake-job-database.ts';
import { newCounts } from '../campaigns/counts.ts';
import { EMPTY_TEMPLATE } from '../templates/templates.ts';
import { DailyLimitError, TemporarySendError } from './email-sender.ts';
import { JobError } from './job-problem.ts';
import { sendQueue } from './send-queue.ts';

const DAY = 24 * 60 * 60_000;
const LIMIT = 3;
const RECIPIENTS = 'campaigns/one/recipients';
const NAMES = ['ana', 'bea', 'cleo', 'dora', 'emma', 'fay', 'gina', 'hana'];
const ACCOUNTS = ['one', 'two'].map((id) => ({ id: `${id}-id`, email: `${id}@example.com` }));
const DEAD = new Error('The program is gone.');

/** Always gives the same numbers for the same start, so that a failure can be repeated. */
const numbersFrom = (start: number) => {
  let state = start;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
};

/** Plays one story of several days, and returns what happened in it. */
function play(start: number) {
  const random = numbersFrom(start);
  const clock = new FakeClock();
  const store = new FakeJobDatabase(clock);
  const seen = new Set<string>();
  const sent: { name: string; from: string; at: number }[] = [];
  const wrong: string[] = [];
  let depth = 0;
  let isCalm = false;

  store.put('settings/sending', { dailyLimit: LIMIT });
  store.put('worker/state', { sentAt: [] });
  store.put('campaigns/one', {
    status: 'running',
    confirmedAt: clock.now(),
    template: { ...EMPTY_TEMPLATE, subject: 'Hello', text: 'We have news.' },
    details: { name: 'Shop', address: '1 Main Street', email: 'shop@example.com', phone: '' },
    counts: newCounts(NAMES.length),
    pictureCount: 0,
  });
  for (const name of NAMES) {
    const person = { email: `${name}@example.com`, firstName: name, lastName: '', linkCode: name };
    store.put(`${RECIPIENTS}/${name}`, { ...person, status: 'waiting', attempts: 0 });
    store.put(`customers/${name}`, person);
  }

  const chosen = () => store.data('settings/sender')?.['senderId'];
  const change = () => {
    const account = ACCOUNTS[Math.floor(random() * 3)];
    if (account) store.put('settings/sender', { senderId: account.id });
    else store.remove('settings/sender');
  };
  const run = () => {
    const account = ACCOUNTS[Math.floor(random() * 2)]!;
    let mayGo = false;
    let isDead = false;
    depth += 1;
    /** Anything can happen between two steps, also another run. */
    const interrupt = () => {
      if (isDead) throw DEAD;
      if (isCalm) return;
      const chance = random();
      if (chance < 0.01) {
        isDead = true;
        seen.add('crash');
        throw DEAD;
      }
      if (chance < 0.06) change();
      else if (chance < 0.1 && depth < 3) run();
      else if (chance < 0.13) clock.advanceMinutes(random());
    };
    const database = store.connect(({ kind, paths }, moment) => {
      interrupt();
      if (!isCalm && random() < 0.01) {
        seen.add(`lost ${kind}`);
        throw new JobError(kind === 'save' ? 'maybe-saved' : 'no-answer');
      }
      if (moment === 'before' && kind === 'read' && paths[0]!.startsWith('customers/')) {
        mayGo = paths.includes('settings/sender') && chosen() === account.id;
      }
    });
    const gmail = {
      emailsLeft: () => 100,
      send: ({ to }: { to: string }) => {
        const name = to.split('@')[0]!;
        if (!mayGo) wrong.push(`${account.id} may not send to ${name}`);
        mayGo = false;
        interrupt();
        const chance = isCalm ? 1 : random();
        if (chance < 0.05) throw new TemporarySendError();
        if (chance < 0.08) throw new DailyLimitError();
        sent.push({ name, from: account.id, at: clock.now().getTime() });
        if (chance < 0.12) throw new Error('Nobody knows.');
        interrupt();
      },
    };
    try {
      sendQueue({ database, gmail, clock, siteAddress: 'https://shop.example.com', account });
    } catch (error) {
      if (error !== DEAD && !(error instanceof JobError)) throw error;
    } finally {
      depth -= 1;
    }
  };

  for (let turn = 0; turn < 60; turn++) {
    if (random() < 0.3) change();
    run();
    clock.advanceMinutes(random() < 0.2 ? 600 : 10);
  }
  // Then everything works again.
  isCalm = true;
  store.put('settings/sender', { senderId: ACCOUNTS[0]!.id });
  for (let turn = 0; turn < 60; turn++) {
    run();
    clock.advanceMinutes(150);
  }
  for (const { from } of sent) seen.add(from);
  return {
    sent,
    wrong,
    seen,
    people: store.list(RECIPIENTS),
    campaign: store.data('campaigns/one'),
  };
}

describe('EC-043 AC-3, AC-5, AC-7: any mix of runs, choices, crashes and lost answers', () => {
  it('sends nobody a second email, keeps the limit, and sends only from the chosen account', () => {
    const seen = new Set<string>();
    for (let start = 1; start <= 300; start++) {
      const story = play(start);
      const when = `story ${start}`;
      expect(story.wrong, when).toEqual([]);
      const names = story.sent.map(({ name }) => name);
      expect(new Set(names).size, when).toBe(names.length);
      for (const { at } of story.sent) {
        const inOneDay = story.sent.filter((other) => other.at >= at && other.at - at < DAY);
        expect(inOneDay.length, when).toBeLessThanOrEqual(LIMIT);
      }
      // Nobody is forgotten, and "sent" is only said when it is true, with the right account.
      expect(story.campaign, when).toMatchObject({ status: 'finished' });
      for (const { firstName, status, senderId } of story.people) {
        const email = story.sent.find(({ name }) => name === firstName);
        if (status === 'sent') expect(email?.from, when).toBe(senderId);
        else expect(['uncertain', 'failed'], when).toContain(status);
        if (status === 'failed') expect(email, when).toBeUndefined();
      }
      for (const one of story.seen) seen.add(one);
    }
    expect([...seen].sort()).toEqual([
      ...['crash', 'lost find', 'lost read', 'lost save'],
      ...['one-id', 'two-id'],
    ]);
  }, 60_000);
});
