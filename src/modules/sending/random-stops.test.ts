/**
 * EC-032: the owner pauses, resumes and cancels at any moment, while runs of two accounts meet each
 * other, crash, are slow and lose their answers.
 */
import { expect, it } from 'vitest';
import { FakeClock } from '../../adapters/fakes/fake-clock.ts';
import { FakeJobDatabase, type WatchSteps } from '../../adapters/fakes/fake-job-database.ts';
import { newCounts } from '../campaigns/counts.ts';
import { EMPTY_TEMPLATE } from '../templates/templates.ts';
import { DailyLimitError, TemporarySendError } from './email-sender.ts';
import { JobError } from './job-problem.ts';
import { sendQueue } from './send-queue.ts';

const MINUTE = 60_000;
const DAY = 24 * 60;
const LIMIT = 4;
const ACCOUNTS = ['one', 'two'].map((id) => ({ id: `${id}-id`, email: `${id}@example.com` }));
const NAMES = ['ana', 'bea', 'cleo', 'dora', 'emma'];
/** EC-045: these are decided without an email. The last one unsubscribes at any moment, or never. */
const UNBUILDABLE = 'abby';
const BOUNCED = 'cara';
const LEAVING = 'dina';
const EVERYBODY = [...NAMES, UNBUILDABLE, BOUNCED, LEAVING];
const CAMPAIGNS = ['aster', 'zinnia'];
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
  const wrong: string[] = [];
  /** Every email that Gmail accepted, as "campaign name". */
  const accepted: string[] = [];
  /** When Gmail got an email that needs a place in the daily limit. */
  const handedOver: number[] = [];
  /** Who is being sent to now, with the time at which Google stops that run. */
  const active = new Map<symbol, { path: string; until: number }>();
  let depth = 0;
  let isCalm = false;

  const now = () => clock.now().getTime();
  const status = (id: string) => store.data(`campaigns/${id}`)!['status'] as string;
  const people = (id: string) => store.list(`campaigns/${id}/recipients`);
  const add = (id: string, names: string[]) => {
    store.put(`campaigns/${id}`, {
      ...{ status: 'running', confirmedAt: clock.now(), pictureCount: 0 },
      template: { ...EMPTY_TEMPLATE, subject: id, text: 'We have news.' },
      details: { name: 'Shop', address: '1 Main Street', email: 'shop@example.com', phone: '' },
      counts: newCounts(names.length),
    });
    for (const name of names) {
      const email = name === UNBUILDABLE ? name : `${name}@example.com`;
      const person = { email, linkCode: name };
      const names = { firstName: name, lastName: '' };
      const waiting = { status: 'waiting', attempts: 0 };
      store.put(`campaigns/${id}/recipients/${name}`, { ...person, ...names, ...waiting });
      store.put(`customers/${name}`, person);
    }
  };
  const isConsistent = (id: string) => {
    const all = people(id);
    const count = (wanted: string) => all.filter((one) => one['status'] === wanted).length;
    const counts = { sent: 0, failed: 0, uncertain: 0, skipped: 0 };
    for (const name of Object.keys(counts) as (keyof typeof counts)[]) counts[name] = count(name);
    const saved = store.data(`campaigns/${id}`)!['counts'];
    if (JSON.stringify(saved) !== JSON.stringify({ total: all.length, ...counts })) return false;
    const isOpen = count('waiting') + count('sending') > 0;
    return status(id) === 'cancelled' || (status(id) === 'finished') === !isOpen;
  };

  /** EC-033: the first finish date that was saved for each campaign. */
  const finishDates = new Map<string, Date>();
  const checkFinishDate = (id: string) => {
    const date = store.data(`campaigns/${id}`)!['finishedAt'];
    if (date instanceof Date !== (status(id) === 'finished')) {
      wrong.push(`${id} is ${status(id)} with the finish date ${String(date)}`);
    }
    if (!(date instanceof Date)) return;
    const first = finishDates.get(id) ?? date;
    finishDates.set(id, first);
    if (first.getTime() !== date.getTime()) wrong.push(`${id} has another finish date`);
  };

  /** The owner presses a button, which only does what the rules allow. */
  const press = () => {
    const id = CAMPAIGNS[Math.floor(random() * 2)]!;
    const from = status(id);
    if (from !== 'running' && from !== 'paused') return;
    const to = random() < 0.08 ? 'cancelled' : from === 'paused' ? 'running' : 'paused';
    store.put(`campaigns/${id}`, { ...store.data(`campaigns/${id}`), status: to });
    seen.add(`${from} to ${to}${depth > 0 ? ' during a run' : ''}`);
  };
  const choose = () => {
    store.put('settings/sender', { senderId: ACCOUNTS[Math.floor(random() * 2)]!.id });
  };

  const run = () => {
    const account = ACCOUNTS[isCalm ? 0 : Math.floor(random() * 2)]!;
    const me = Symbol();
    const until = now() + 6 * MINUTE;
    let isDead = false;
    /** Whether the last step found this campaign running, right before Gmail gets the email. */
    let mayLeave: string | undefined;
    /** EC-045: who was waiting in a campaign that was not running, right before a step. */
    let resting = new Set<string>();
    /** Anything can happen between two steps, also another run. */
    const interrupt = () => {
      if (isDead || now() > until) throw DEAD;
      if (isCalm) return;
      const chance = random();
      if (chance < 0.01) {
        isDead = true;
        seen.add('crash');
        throw DEAD;
      }
      if (chance < 0.05) press();
      else if (chance < 0.06) choose();
      else if (chance < 0.09 && depth < 3) run();
      else if (chance < 0.12) clock.advanceMinutes(random() * 2);
      else if (chance > 0.998 && !store.data(`unsubscribes/${LEAVING}`)) {
        store.put(`unsubscribes/${LEAVING}`, { at: clock.now(), applied: false });
      }
    };
    const watch: WatchSteps = ({ kind, paths, changes }, moment) => {
      const [first] = changes;
      mayLeave = undefined;
      if (moment === 'after' && first && resting.has(first.path)) {
        const { status: result, reason } = store.data(first.path)!;
        // A stop right before "sending" is saved is found by the last question before the email.
        if (result !== 'waiting' && result !== 'sending') {
          wrong.push(`${first.path} is ${String(result)} (${String(reason)}) after a stop`);
        }
      }
      if (moment === 'after' && kind === 'read' && paths.length === 1) {
        const id = CAMPAIGNS.find((one) => paths[0] === `campaigns/${one}`);
        if (id && status(id) === 'running') mayLeave = id;
      }
      if (moment === 'after' && first?.data['status'] === 'sending') {
        active.set(me, { path: first.path, until });
      }
      if (moment === 'before' && first?.data['reason'] === 'run-stopped') {
        const isActive = [...active].some(
          ([other, one]) => other !== me && one.path === first.path && one.until >= now(),
        );
        if (isActive) wrong.push(`${first.path} was closed while a run was sending to her`);
      }
      if (kind === 'save') {
        for (const id of CAMPAIGNS) {
          if (!isConsistent(id)) wrong.push(`${id} is not consistent`);
          checkFinishDate(id);
        }
        for (const { data } of moment === 'before' ? changes : []) {
          const date = data['finishedAt'];
          if (date instanceof Date && date.getTime() !== now()) wrong.push('an old finish date');
        }
      }
      interrupt();
      if (!isCalm && random() < 0.01) {
        seen.add(`lost ${kind}`);
        throw new JobError(kind === 'save' ? 'maybe-saved' : 'no-answer');
      }
      resting = new Set();
      if (kind !== 'save' || moment === 'after') return;
      const stopped = CAMPAIGNS.filter((id) => status(id) !== 'running');
      const entries = stopped.flatMap((id) =>
        EVERYBODY.map((name) => `campaigns/${id}/recipients/${name}`),
      );
      resting = new Set(entries.filter((path) => store.data(path)?.['status'] === 'waiting'));
    };
    const send = ({ to, subject }: { to: string; subject: string }) => {
      if (!isCalm && mayLeave !== subject) wrong.push(`${subject} was not running for ${to}`);
      interrupt();
      const chance = isCalm ? 1 : random();
      if (chance < 0.05) throw new DailyLimitError();
      handedOver.push(now());
      if (chance < 0.35) throw new TemporarySendError();
      accepted.push(`${subject} ${to.split('@')[0]!}`);
      if (chance < 0.4) throw new Error('Nobody knows.');
      interrupt();
    };
    depth += 1;
    try {
      sendQueue({
        database: store.connect(watch),
        gmail: { emailsLeft: () => 100, send },
        ...{ clock, siteAddress: 'https://shop.example.com', account },
      });
    } catch (error) {
      if (error !== DEAD && !(error instanceof JobError)) throw error;
    } finally {
      depth -= 1;
      active.delete(me);
    }
  };

  store.put('settings/sending', { dailyLimit: LIMIT });
  store.put('settings/sender', { senderId: ACCOUNTS[0]!.id });
  // As it was saved before EC-032, without the list of those who were started.
  store.put('worker/state', { sentAt: [] });
  store.put(`suppressions/${BOUNCED}`, { bouncedAt: clock.now() });
  store.put(`unsubscribeLinks/${LEAVING}`, { customerIds: [LEAVING] });
  for (const id of CAMPAIGNS) {
    add(id, EVERYBODY);
    clock.advanceMinutes(1);
  }
  let mostStarted = 0;
  for (let turn = 0; turn < 40; turn++) {
    if (random() < 0.2) press();
    run();
    const started = store.data('worker/state')!['started'] as unknown[] | undefined;
    mostStarted = Math.max(mostStarted, started?.length ?? 0);
    clock.advanceMinutes(random() < 0.3 ? 600 : 10);
  }

  // Then everything works again. First, nothing is resumed yet.
  isCalm = true;
  store.put('settings/sender', { senderId: ACCOUNTS[0]!.id });
  clock.advanceMinutes(11);
  const stopped = CAMPAIGNS.filter((id) => status(id) !== 'running');
  const ofStopped = () => accepted.filter((one) => stopped.includes(one.split(' ')[0]!)).length;
  const before = ofStopped();
  run();
  for (const id of stopped) {
    if (people(id).some((one) => one['status'] === 'sending')) wrong.push(`${id} left her behind`);
  }
  if (ofStopped() !== before) wrong.push('an email of a stopped campaign was sent');
  for (const id of CAMPAIGNS) {
    const campaign = store.data(`campaigns/${id}`)!;
    if (campaign['status'] === 'paused') {
      seen.add('paused at the end');
      store.put(`campaigns/${id}`, { ...campaign, status: 'running' });
    }
  }
  for (let turn = 0; turn < 8; turn++) {
    run();
    clock.advanceMinutes(DAY + 10);
  }
  // No place and nobody who was started is kept for ever: a new campaign can use the whole limit.
  add('last', NAMES.slice(0, LIMIT));
  run();
  return {
    ...{ wrong, seen, accepted, handedOver, mostStarted, status, people, isConsistent },
    state: store.data('worker/state')!,
  };
}

it('EC-032: any mix of stops, runs, crashes and lost answers sends nobody a second email, and loses nobody', () => {
  const seen = new Set<string>();
  for (let start = 1; start <= 200; start++) {
    const when = `story ${start}`;
    const story = play(start);
    expect(story.wrong, when).toEqual([]);
    expect(new Set(story.accepted).size, when).toBe(story.accepted.length);
    for (const at of story.handedOver) {
      const inOneDay = story.handedOver.filter(
        (other) => other >= at && other - at < DAY * MINUTE,
      ).length;
      expect(inOneDay, when).toBeLessThanOrEqual(LIMIT);
    }
    for (const id of CAMPAIGNS) {
      expect(story.isConsistent(id), when).toBe(true);
      expect(['finished', 'cancelled'], when).toContain(story.status(id));
      for (const { firstName, status, reason } of story.people(id)) {
        const isAccepted = story.accepted.includes(`${id} ${firstName as string}`);
        // Only a cancelled campaign may leave somebody without any result.
        let ends = ['sent', 'failed', 'uncertain'];
        if (firstName === UNBUILDABLE) ends = ['failed'];
        if (firstName === BOUNCED) ends = ['skipped'];
        if (firstName === LEAVING) ends.push('skipped');
        if (story.status(id) === 'cancelled') ends.push('waiting');
        expect(ends, when).toContain(status);
        if (status === 'failed') {
          expect(reason === 'cannot-be-built', when).toBe(firstName === UNBUILDABLE);
        }
        if (status === 'skipped') {
          expect(reason, when).toBe(firstName === BOUNCED ? 'bounced' : 'unsubscribed');
          seen.add(reason as string);
        }
        if (status !== 'uncertain') expect(isAccepted, when).toBe(status === 'sent');
        seen.add(`${story.status(id)}: ${status as string}`);
      }
    }
    expect(story.status('last'), when).toBe('finished');
    expect(story.state['sentAt'], when).toHaveLength(LIMIT);
    expect(story.state['started'], when).toHaveLength(1);
    // Each run removes what the earlier ones left there.
    expect(story.mostStarted, when).toBeLessThan(10);
    for (const one of story.seen) seen.add(one);
  }
  expect([...seen].sort()).toEqual([
    'bounced',
    ...['cancelled: failed', 'cancelled: sent', 'cancelled: skipped'],
    ...['cancelled: uncertain', 'cancelled: waiting'],
    'crash',
    ...['finished: failed', 'finished: sent', 'finished: skipped', 'finished: uncertain'],
    ...['lost find', 'lost read', 'lost save'],
    'paused at the end',
    ...['paused to cancelled', 'paused to cancelled during a run'],
    ...['paused to running', 'paused to running during a run'],
    ...['running to cancelled', 'running to cancelled during a run'],
    ...['running to paused', 'running to paused during a run'],
    'unsubscribed',
  ]);
}, 60_000);
