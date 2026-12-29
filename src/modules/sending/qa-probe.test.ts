/** EC-030, EC-031: random runs of two accounts, with a page that is open all the time. */
import { expect, it } from 'vitest';
import { FakeClock } from '../../adapters/fakes/fake-clock.ts';
import { FakeJobDatabase, type WatchSteps } from '../../adapters/fakes/fake-job-database.ts';
import { newCounts, readCounts } from '../campaigns/counts.ts';
import { checkPause } from '../campaigns/progress.ts';
import { EMPTY_TEMPLATE } from '../templates/templates.ts';
import { DailyLimitError, TemporarySendError } from './email-sender.ts';
import { JobError } from './job-problem.ts';
import { sendQueue } from './send-queue.ts';
import { readSender } from './sending-account.ts';

const DAY = 24 * 60;
const OWNER = 'owner@example.com';
const CAMPAIGNS = ['zinnia', 'aster'];
const ACCOUNTS = ['shop-id', 'other-id'];

const setUp = (dailyLimit: number) => {
  const clock = new FakeClock();
  const store = new FakeJobDatabase(clock);
  store.put('settings/sending', { dailyLimit });
  store.put('settings/sender', { senderId: 'shop-id' });
  store.put('worker/state', { sentAt: [] });
  store.put(`allowedUsers/${OWNER}`, {});
  const details = { name: 'Shop', address: '1 Main Street', email: 'shop@example.com', phone: '' };
  const template = { ...EMPTY_TEMPLATE, subject: 'Hello', text: 'We have news.' };
  for (const id of CAMPAIGNS) {
    store.put(`campaigns/${id}`, {
      ...{ status: 'running', confirmedAt: clock.now(), template, details },
      ...{ counts: newCounts(4), pictureCount: 0 },
    });
    for (const name of ['ana', 'bea', 'cleo', 'dora'].map((first) => `${first}${id}`)) {
      const person = { email: `${name}@example.com`, linkCode: `code${name}` };
      const names = { firstName: name, lastName: '' };
      const waiting = { status: 'waiting', attempts: 0 };
      store.put(`campaigns/${id}/recipients/${name}`, { ...person, ...names, ...waiting });
      store.put(`customers/${name}`, person);
    }
    clock.advanceMinutes(1);
  }
  let tests = 0;
  const addTest = () => {
    tests += 1;
    store.put(`testEmails/${tests}`, {
      ...{ to: OWNER, firstName: 'Ana', lastName: '', customerId: '', pictureCount: 0, details },
      template: { ...template, subject: `Test ${tests}` },
      ...{ status: 'waiting', attempts: 0, needsJob: true, requestedAt: clock.now() },
    });
  };
  /** The campaigns whose pages say "no emails are being sent right now". */
  const claims = () => {
    const chosenId = store.data('settings/sender')!['senderId'] as string;
    const data = store.data(`senders/${chosenId}`);
    const sender = data && readSender(chosenId, data);
    return CAMPAIGNS.filter((id) => {
      const { status, counts } = store.data(`campaigns/${id}`)!;
      const campaign = { id, counts: readCounts(counts) };
      const pause = checkPause(campaign, { chosenId, sender }, clock.now());
      if (status !== 'running' || pause?.kind !== 'limit-reached') return false;
      // As LimitPause in the panel decides it.
      return pause.dailyLimit === store.data('settings/sending')!['dailyLimit'];
    });
  };
  return { clock, store, addTest, claims };
};

/** The same numbers for the same seed, so that a failure can be repeated. */
const randomNumbers = (seed: number) => {
  let state = seed * 7919;
  return (below: number) => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    return (state >> 8) % below;
  };
};

it('no page says that nothing is sent while an email leaves, and nobody gets a second one', () => {
  let sends = 0;
  let claimed = 0;
  for (let seed = 1; seed <= 300; seed++) {
    const random = randomNumbers(seed);
    const { clock, store, addTest, claims } = setUp(1 + random(5));
    const sent: string[] = [];
    const runOnce = (id: string, trouble: number) => {
      const stopAt = random(60);
      const refuseAt = random(4);
      let steps = 0;
      let tried = 0;
      const watch: WatchSteps = ({ kind, paths }, moment) => {
        steps += 1;
        if (trouble === 1 && steps > stopAt) throw new Error('This run was stopped.');
        if (kind !== 'save') return;
        if (trouble === 2 && steps === stopAt && moment === 'after') {
          throw new JobError('maybe-saved');
        }
        // Another copy of the job changes the places or the report right before saving.
        const path = paths[random(paths.length)]!;
        const isShared = path === 'worker/state' || path.startsWith('senders/');
        const data = isShared && random(3) === 0 && store.data(path);
        if (trouble === 3 && moment === 'before' && data) store.put(path, data);
      };
      const send = ({ to, subject }: { to: string; subject: string }) => {
        sends += 1;
        expect(claims(), `seed ${seed}`).toEqual([]);
        tried += 1;
        if (trouble === 4 && tried > refuseAt) throw new DailyLimitError();
        if (trouble === 5 && random(3) === 0) throw new TemporarySendError();
        sent.push(to === OWNER ? subject : to);
      };
      const run = () =>
        sendQueue({
          ...{ database: store.connect(watch), clock, gmail: { send, emailsLeft: () => 1000 } },
          ...{
            siteAddress: 'https://shop.example.com',
            account: { id, email: `${id}@example.com` },
          },
        });
      try {
        run();
      } catch (error) {
        const isExpected = error instanceof JobError || String(error).includes('was stopped');
        if (!isExpected) throw error;
      }
    };
    for (let turn = 0; turn < 14; turn++) {
      const act = random(7);
      if (act === 0) store.put('settings/sending', { dailyLimit: 1 + random(8) });
      if (act === 1) addTest();
      if (act === 2) store.put('settings/sender', { senderId: ACCOUNTS[random(2)]! });
      if (act === 3) clock.advanceMinutes(DAY + 7);
      runOnce(ACCOUNTS[random(2)]!, random(6));
      claimed += claims().length;
      clock.advanceMinutes(10);
    }
    expect(new Set(sent).size, `seed ${seed}`).toBe(sent.length);
    // Without trouble, nothing waits for ever.
    store.put('settings/sending', { dailyLimit: 100 });
    store.put('settings/sender', { senderId: 'shop-id' });
    for (let day = 0; day < 4; day++) {
      clock.advanceMinutes(DAY + 7);
      runOnce('shop-id', 0);
    }
    const statuses = store.list('campaigns').map(({ status }) => status);
    expect(statuses, `seed ${seed}`).toEqual(['finished', 'finished']);
  }
  // Otherwise this test would prove nothing.
  expect(sends).toBeGreaterThan(1000);
  expect(claimed).toBeGreaterThan(300);
}, 30_000);
