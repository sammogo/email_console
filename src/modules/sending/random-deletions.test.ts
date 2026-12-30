/**
 * EC-045: customers are deleted, added again and get other addresses at any moment, while the owner
 * confirms, pauses and cancels campaigns, and runs of two accounts meet each other, crash and lose
 * their answers.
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
const LIMIT = 6;
const OWNER = 'owner@example.com';
const ACCOUNTS = ['one', 'two'].map((id) => ({ id: `${id}-id`, email: `${id}@example.com` }));
const ADDRESSES = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
const CONFIRMED = ['aster', 'zinnia'];
const DRAFTS = ['lily', 'rose'];
const CAMPAIGNS = [...CONFIRMED, ...DRAFTS];
/** Everything that the database holds, except the customers themselves. */
const COLLECTIONS = [
  ...['campaigns', ...CAMPAIGNS.map((id) => `campaigns/${id}/recipients`), 'testEmails'],
  ...['erasures', 'worker', 'senders', 'settings', 'suppressions', 'unsubscribes'],
  ...['unsubscribeLinks', 'movedAddresses'],
];
const DEAD = new Error('The program is gone.');

interface Person {
  /** Nobody else ever has this name or code. */
  name: string;
  code: string;
  address: string;
}
/** How far the panel is with confirming a draft. */
interface Attempt {
  phase: 'none' | 'read' | 'started' | 'half' | 'saved' | 'stopped';
  /** Those that the panel read, who can be deleted meanwhile. */
  people: Person[];
  at: number;
}

/** Always gives the same numbers for the same start, so that a failure can be repeated. */
const numbersFrom = (start: number) => {
  let state = start;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
};

/** Plays one story. In a gentle one nothing goes wrong, so every email has a certain result. */
function play(start: number, isGentle: boolean) {
  const random = numbersFrom(start);
  const pick = <T>(all: T[]): T => all[Math.floor(random() * all.length)]!;
  const clock = new FakeClock();
  const store = new FakeJobDatabase(clock);
  const seen = new Set<string>();
  const wrong: string[] = [];
  /** Every email that Gmail accepted, as "campaign code". */
  const accepted: string[] = [];
  const living = new Map<string, Person>();
  const deleted = new Map<string, Person>();
  const attempts = new Map<string, Attempt>();
  let people = 0;
  let tests = 0;
  let depth = 0;
  let isCalm = false;

  const now = () => clock.now().getTime();
  const status = (id: string) => store.data(`campaigns/${id}`)!['status'] as string;
  const entries = (id: string) => store.list(`campaigns/${id}/recipients`);
  const setStatus = (id: string, to: string) =>
    store.put(`campaigns/${id}`, { ...store.data(`campaigns/${id}`), status: to });
  const emailOf = (address: string) => `${address}@example.com`;
  const free = () => {
    const used = new Set([...living.values()].map(({ address }) => address));
    return ADDRESSES.filter((address) => !used.has(address));
  };

  const saveCustomer = (person: Person) => {
    const { name, code, address } = person;
    living.set(code, person);
    const fields = { email: emailOf(address), firstName: name, lastName: '', linkCode: code };
    store.put(`customers/id-${address}`, fields);
    const { customerIds = [] } = (store.data(`unsubscribeLinks/${code}`) ?? {}) as {
      customerIds?: string[];
    };
    const ids = [...new Set([...customerIds, `id-${address}`])];
    store.put(`unsubscribeLinks/${code}`, { customerIds: ids });
  };
  const addCustomer = () => {
    const [address] = free();
    if (!address) return;
    people += 1;
    if ([...deleted.values()].some((one) => one.address === address)) seen.add('added again');
    saveCustomer({ name: `Name${people}.`, code: `code${people}`, address });
  };
  const deleteCustomer = () => {
    if (living.size === 0) return;
    const person = pick([...living.values()]);
    const { code, address } = person;
    living.delete(code);
    deleted.set(code, person);
    store.remove(`customers/id-${address}`);
    store.put(`erasures/${code}`, {
      ...{ customerId: `id-${address}`, requestedAt: clock.now(), done: false },
    });
    seen.add(depth > 0 ? 'deleted during a run' : 'deleted');
  };
  const moveCustomer = () => {
    const [address] = free();
    if (!address || living.size === 0) return;
    const person = pick([...living.values()]);
    store.remove(`customers/id-${person.address}`);
    store.put(`movedAddresses/id-${person.address}`, { linkCode: person.code });
    saveCustomer({ ...person, address });
    // The panel takes her block along in the same step.
    const block = store.data(`suppressions/id-${person.address}`);
    const path = `suppressions/id-${address}`;
    if (block) store.put(path, { ...block, ...store.data(path) });
    seen.add('moved');
  };
  const unsubscribe = () => {
    const code = `code${1 + Math.floor(random() * people)}`;
    if (store.data(`unsubscribes/${code}`)) return;
    store.put(`unsubscribes/${code}`, { at: clock.now(), applied: false });
    seen.add(deleted.has(code) ? 'unsubscribed after deleting' : 'unsubscribed');
  };
  /** Every address of everybody who asked, also when somebody else has it by now. */
  const unsubscribedIds = () => {
    const codes = Array.from({ length: people }, (_, index) => `code${index + 1}`);
    const asked = codes.filter((code) => store.data(`unsubscribes/${code}`));
    return new Set(
      asked.flatMap((code) => store.data(`unsubscribeLinks/${code}`)!['customerIds'] as string[]),
    );
  };
  /** Everybody who is waiting, with the status of the campaign. */
  const waitingNow = () => {
    const found = new Map<string, string>();
    for (const id of CAMPAIGNS) {
      for (const address of ADDRESSES) {
        const path = `campaigns/${id}/recipients/id-${address}`;
        if (store.data(path)?.['status'] === 'waiting') found.set(path, status(id));
      }
    }
    return found;
  };
  const askForTest = () => {
    // Her preview can still be open after she was deleted.
    const known = [...living.values(), ...(random() < 0.3 ? deleted.values() : [])];
    if (known.length === 0) return;
    const { name, address } = pick(known);
    tests += 1;
    store.put(`testEmails/test${tests}`, {
      ...{ to: OWNER, customerId: `id-${address}`, firstName: name, lastName: '' },
      ...{ template: { ...EMPTY_TEMPLATE, subject: 'test', text: 'We have news.' }, details },
      ...{ status: 'waiting', attempts: 0, needsJob: true, pictureCount: 0 },
      requestedAt: clock.now(),
    });
  };
  const details = { name: 'Shop', address: '1 Main Street', email: 'shop@example.com', phone: '' };

  const saveEntry = (id: string, { name, code, address }: Person) =>
    store.put(`campaigns/${id}/recipients/id-${address}`, {
      ...{ email: emailOf(address), firstName: name, lastName: '', linkCode: code },
      ...{ status: 'waiting', attempts: 0 },
    });
  const freeze = (id: string, total: number) =>
    store.put(`campaigns/${id}`, {
      ...{ status: 'running', confirmedAt: clock.now(), pictureCount: 0, details },
      template: { ...EMPTY_TEMPLATE, subject: id, text: 'We have news.' },
      counts: newCounts(total),
    });
  /** The next step of confirming a draft, as the panel does it. */
  const confirm = (id: string) => {
    const attempt = attempts.get(id)!;
    const { phase, people: list } = attempt;
    const go = (next: Attempt['phase']) => Object.assign(attempt, { phase: next, at: now() });
    if (phase === 'none') {
      attempt.people = [...living.values()];
      if (status(id) === 'draft' && attempt.people.length > 0) go('read');
      return;
    }
    if (phase === 'read') {
      // Nobody waits that long between reading the customers and the first step.
      if (now() - attempt.at > 4 * MINUTE) return go('none');
      setStatus(id, 'preparing');
      return go('started');
    }
    if (phase === 'stopped') {
      if (now() - attempt.at < 5 * MINUTE) return;
      setStatus(id, 'draft');
      return go('none');
    }
    if (random() < 0.25) {
      seen.add(`attempt stopped: ${phase}`);
      return go('stopped');
    }
    const middle = Math.ceil(list.length / 2);
    if (phase === 'started') {
      const wanted = new Set(list.map(({ address }) => `id-${address}`));
      for (const address of ADDRESSES) {
        if (!wanted.has(`id-${address}`)) store.remove(`campaigns/${id}/recipients/id-${address}`);
      }
      for (const one of list.slice(0, middle)) saveEntry(id, one);
      return go('half');
    }
    if (phase === 'half') {
      for (const one of list.slice(middle)) saveEntry(id, one);
      return go('saved');
    }
    freeze(id, list.length);
    if (list.some(({ code }) => deleted.has(code))) seen.add('confirmed with a deleted customer');
    go('none');
  };

  const press = () => {
    const id = pick(CAMPAIGNS);
    const from = status(id);
    if (from !== 'running' && from !== 'paused') return;
    setStatus(id, random() < 0.2 ? 'cancelled' : from === 'paused' ? 'running' : 'paused');
  };
  const choose = () => store.put('settings/sender', { senderId: pick(ACCOUNTS).id });
  const act = () => {
    const chance = random();
    if (chance < 0.25) deleteCustomer();
    else if (chance < 0.4) addCustomer();
    else if (chance < 0.5) moveCustomer();
    else if (chance < 0.52) unsubscribe();
    else if (chance < 0.6) askForTest();
    else if (chance < 0.85) confirm(pick(DRAFTS));
    else if (chance < 0.97) press();
    else choose();
  };

  /** What must be right after every single change. */
  const check = (when: string) => {
    for (const id of CAMPAIGNS) {
      const all = entries(id);
      for (const { linkCode, email, firstName, reason, isErased } of all) {
        const code = linkCode as string;
        const isDone = store.data(`erasures/${code}`)?.['done'] === true;
        if (isDone && (email || firstName)) wrong.push(`${when}: ${id} still names ${code}`);
        if (living.has(code) && (!email || !firstName || isErased || reason === 'customer-deleted'))
          wrong.push(`${when}: ${id} lost ${code}, who is a customer`);
        // Every email here can be built, unless the job tries it for somebody who was erased.
        if (reason === 'cannot-be-built') wrong.push(`${when}: ${id} says that ${code} failed`);
      }
      const state = status(id);
      // EC-033
      const date = store.data(`campaigns/${id}`)!['finishedAt'];
      if (date instanceof Date !== (state === 'finished')) {
        wrong.push(`${when}: ${id} is ${state} with the finish date ${String(date)}`);
      }
      if (state === 'draft' || state === 'preparing') continue;
      const count = (wanted: string) => all.filter((one) => one['status'] === wanted).length;
      const [sent, failed] = [count('sent'), count('failed')];
      const results = { sent, failed, uncertain: count('uncertain'), skipped: count('skipped') };
      const counts = store.data(`campaigns/${id}`)!['counts'];
      if (JSON.stringify(counts) !== JSON.stringify({ total: all.length, ...results })) {
        wrong.push(`${when}: ${id} does not add up`);
      }
      const isOpen = count('waiting') + count('sending') > 0;
      if (state !== 'cancelled' && (state === 'finished') === isOpen) {
        wrong.push(`${when}: ${id} is ${state}`);
      }
    }
  };

  const run = () => {
    const account = isCalm ? ACCOUNTS[0]! : pick(ACCOUNTS);
    const until = now() + 6 * MINUTE;
    let isDead = false;
    /** Whether she was deleted already when the job asked whether she may get the email. */
    let isGone = false;
    let sendingTo = '';
    /** Who had unsubscribed when the job last looked for requests. */
    let unsubscribed = new Set<string>();
    /** Who was waiting right before a step. */
    let waiting = new Map<string, string>();
    const interrupt = () => {
      if (isDead || now() > until) throw DEAD;
      if (isCalm) return;
      const chance = random();
      if (chance < 0.06) act();
      else if (chance < 0.09 && depth < 3) run();
      else if (!isGentle && chance < 0.1) {
        isDead = true;
        seen.add('crash');
        throw DEAD;
      } else if (!isGentle && chance < 0.12) clock.advanceMinutes(random() * 2);
    };
    const watch: WatchSteps = ({ kind, paths, changes }, moment) => {
      if (moment === 'before') interrupt();
      if (moment === 'before' && kind === 'read' && paths[2]?.startsWith('unsubscribes/')) {
        isGone = deleted.has(paths[2].split('/')[1]!);
      }
      if (moment === 'before' && kind === 'find' && paths[0] === 'unsubscribes') {
        unsubscribed = unsubscribedIds();
      }
      const [first] = changes;
      const from = moment === 'after' && first && waiting.get(first.path);
      if (from) {
        const { status: result, reason } = store.data(first.path)!;
        const isDecided = result !== 'waiting' && result !== 'sending';
        // Only erasing also decides about somebody in a paused campaign.
        const isRight = from === 'running' || (from === 'paused' && reason === 'customer-deleted');
        if (isDecided && !isRight) {
          wrong.push(`${first.path} is ${String(reason)} in a campaign that was ${from}`);
        }
      }
      if (moment === 'after' && first?.data['status'] === 'sending') {
        const code = store.data(first.path)!['linkCode'] as string | undefined;
        sendingTo = code ? `${first.path.split('/')[1]!} ${code}` : 'test';
        if (code && isGone) wrong.push(`${sendingTo} was started after she was deleted`);
        if (code && unsubscribed.has(first.path.split('/').at(-1)!)) {
          wrong.push(`${sendingTo} was started after she unsubscribed`);
        }
      }
      if (moment === 'after' && kind === 'save') check(paths.join());
      if (moment === 'after') interrupt();
      if (!isCalm && !isGentle && random() < 0.01) {
        seen.add(`lost ${kind}`);
        throw new JobError(kind === 'save' ? 'maybe-saved' : 'no-answer');
      }
      if (kind === 'save') waiting = moment === 'before' ? waitingNow() : new Map<string, string>();
    };
    const send = ({ to, subject }: { to: string; subject: string }) => {
      interrupt();
      const isTest = sendingTo === 'test';
      if (isTest !== (to === OWNER)) wrong.push(`${sendingTo} went to ${to}`);
      if (!isTest && !sendingTo.startsWith(`${subject} `)) wrong.push(`${subject} was mixed up`);
      const chance = isCalm ? 1 : random();
      if (chance < 0.05) throw new DailyLimitError();
      if (chance < 0.25) throw new TemporarySendError();
      if (!isTest) accepted.push(sendingTo);
      if (!isGentle && chance < 0.3) throw new Error('Nobody knows.');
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
      if (isCalm) wrong.push(`a calm run ended with "${(error as Error).message}"`);
    } finally {
      depth -= 1;
    }
  };

  store.put('settings/sending', { dailyLimit: LIMIT });
  store.put('settings/sender', { senderId: ACCOUNTS[0]!.id });
  store.put(`allowedUsers/${OWNER}`, {});
  store.put('worker/state', { sentAt: [] });
  for (let index = 0; index < 5; index++) addCustomer();
  for (const id of CONFIRMED) {
    for (const person of living.values()) saveEntry(id, person);
    freeze(id, living.size);
    clock.advanceMinutes(1);
  }
  for (const id of DRAFTS) {
    store.put(`campaigns/${id}`, { status: 'draft' });
    attempts.set(id, { phase: 'none', people: [], at: 0 });
  }
  for (let turn = 0; turn < 40; turn++) {
    for (let times = 0; times < 3; times++) {
      act();
      check(`turn ${turn}`);
    }
    run();
    clock.advanceMinutes(random() < 0.3 ? 600 : random() * 10);
  }

  // Then everything works again, and nobody is deleted any more.
  isCalm = true;
  store.put('settings/sender', { senderId: ACCOUNTS[0]!.id });
  for (const id of CAMPAIGNS) {
    if (status(id) === 'preparing') setStatus(id, 'draft');
    if (status(id) === 'paused') setStatus(id, 'running');
  }
  for (let turn = 0; turn < 12; turn++) {
    clock.advanceMinutes(DAY + 10);
    run();
  }
  const everything = JSON.stringify(COLLECTIONS.map((name) => store.list(name)));
  return { wrong, seen, accepted, deleted, status, entries, store, everything };
}

it.each([
  ['with crashes and lost answers', false],
  ['when nothing goes wrong', true],
])(
  'EC-045: any mix of deletions, runs and stops names nobody who was deleted, and counts right, %s',
  (_name, isGentle) => {
    const seen = new Set<string>();
    for (let start = 1; start <= 80; start++) {
      const when = `story ${start}`;
      const story = play(start, isGentle);
      // The first ones say what happened. A mistake that stays is found again after each step.
      expect(story.wrong.slice(0, 3), when).toEqual([]);
      expect(new Set(story.accepted).size, when).toBe(story.accepted.length);
      expect(story.deleted.size, when).toBeGreaterThan(0);
      for (const { name, code } of story.deleted.values()) {
        expect(story.store.data(`erasures/${code}`), when).toMatchObject({ done: true });
        expect(story.everything, `${when}, ${code}`).not.toContain(`"${name}"`);
      }
      for (const id of CAMPAIGNS) {
        for (const { linkCode, status, reason, email } of story.entries(id)) {
          const code = linkCode as string;
          expect(email === '', `${when}, ${id} ${code}`).toBe(story.deleted.has(code));
          const isAccepted = story.accepted.includes(`${id} ${code}`);
          if (status !== 'uncertain') expect(isAccepted, when).toBe(status === 'sent');
          if (isGentle) expect(status, when).not.toBe('uncertain');
          seen.add(`${story.status(id)}: ${status as string}`);
          if (reason) seen.add(reason as string);
        }
      }
      for (const one of story.seen) seen.add(one);
    }
    // Otherwise the stories would prove less than they say.
    const mustHappen = [
      ...['deleted', 'deleted during a run', 'added again', 'moved', 'unsubscribed'],
      ...['unsubscribed after deleting', 'confirmed with a deleted customer'],
      ...['attempt stopped: started', 'attempt stopped: half', 'attempt stopped: saved'],
      ...['finished: sent', 'finished: skipped', 'cancelled: waiting', 'cancelled: sent'],
      ...['customer-deleted', 'customer-gone'],
      ...(isGentle ? [] : ['crash', 'lost find', 'lost read', 'lost save', 'finished: uncertain']),
    ];
    expect([...seen]).toEqual(expect.arrayContaining(mustHappen));
  },
  120_000,
);
