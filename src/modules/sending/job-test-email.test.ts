/** Single steps for test emails. tests-in-queue.test.ts has the whole runs. */
import { describe, expect, it } from 'vitest';
import { FakeClock } from '../../adapters/fakes/fake-clock.ts';
import { FakeJobDatabase } from '../../adapters/fakes/fake-job-database.ts';
import {
  checkBeforeTest,
  endTest,
  findTests,
  readTestEmail,
  saveDelay,
  saveTestOutcome,
  type TestOutcome,
} from './job-test-email.ts';
import { JobError } from './job-problem.ts';

const PATH = 'testEmails/one';
const OWNER = 'owner@example.com';
const APPROVAL = `allowedUsers/${OWNER}`;
const DETAILS = { name: 'Shop', address: '1 Main Street', email: 'shop@example.com', phone: '' };
const TEMPLATE = {
  ...{ subject: 'Hello', heading: '', text: 'Hi', buttonLabel: '', buttonUrl: '' },
  fallbacks: { firstName: 'there', lastName: '', fullName: 'there' },
};
const TEST = {
  ...{ to: OWNER, template: TEMPLATE, details: DETAILS, customerId: 'ana', pictureCount: 2 },
  ...{ firstName: 'Ana', lastName: 'Lopez', status: 'waiting', attempts: 1, needsJob: true },
};
/** The previewed customer after the test has its result. */
const NOBODY = { customerId: '', firstName: '', lastName: '' };
const setUp = (data: Record<string, unknown> = TEST) => {
  const store = new FakeJobDatabase(new FakeClock());
  store.put(PATH, data);
  return { store, record: store.read([PATH])[0]! };
};
const read = (change: object) =>
  readTestEmail({ path: PATH, updateTime: '', data: { ...TEST, ...change } });

describe('EC-030: reading a test', () => {
  it('AC-4: has the code "test", also when the record holds another one', () => {
    expect(read({ linkCode: 'codeana' })).toEqual({
      ...{ template: TEMPLATE, details: DETAILS, pictureCount: 2, attempts: 1 },
      customer: { email: OWNER, firstName: 'Ana', lastName: 'Lopez', linkCode: 'test' },
    });
  });

  it.each([
    [true, true],
    ['yes', undefined],
  ])('uses the neutral greeting only when it is true (%s)', (neutralGreeting, expected) => {
    expect(read({ neutralGreeting })!.customer.neutralGreeting).toBe(expected);
  });

  it.each([
    { template: null },
    { details: undefined },
    { pictureCount: 1.5 },
    { to: 1 },
    { to: 'a/b@example.com' },
    { firstName: undefined },
    { lastName: null },
    { attempts: 0.5 },
    { attempts: undefined },
  ])('refuses the damaged record %j', (change) => {
    expect(read(change)).toBeUndefined();
  });
});

describe('EC-030: the last check', () => {
  const account = { id: 'me', email: 'me@example.com' };

  it.each([
    ['me', true, 'may-receive'],
    ['me', false, 'not-approved'],
    ['other', true, 'not-chosen'],
    // The chosen account decides what becomes of the test.
    ['other', false, 'not-chosen'],
  ])('chosen: %s, approved: %s', (senderId, isApproved, expected) => {
    const { store } = setUp();
    store.put('settings/sender', { senderId });
    if (isApproved) store.put(APPROVAL, {});
    const steps: string[][] = [];
    const database = store.connect(({ paths }, moment) => {
      if (moment === 'before') steps.push(paths);
    });
    expect(checkBeforeTest({ database, account }, OWNER)).toBe(expected);
    expect(steps).toEqual([[APPROVAL, 'settings/sender']]);
  });

  it.each(['damaged-record', 'no-answer', undefined] as const)('the problem %s', (problem) => {
    const error = problem ? new JobError(problem) : new Error('Unknown');
    const database = setUp().store.connect(() => {
      throw error;
    });
    const check = () => checkBeforeTest({ database, account }, OWNER);
    if (problem === 'damaged-record') expect(check()).toBe('not-approved');
    else expect(check).toThrow(error);
  });
});

describe('EC-030: finding tests', () => {
  it('finds up to 20 that need the job', () => {
    const { store } = setUp();
    store.put('testEmails/done', { ...TEST, needsJob: false });
    expect(findTests(store).map(({ path }) => path)).toEqual([PATH]);
    for (let index = 0; index < 30; index++) store.put(`testEmails/${index}`, TEST);
    expect(findTests(store)).toHaveLength(20);
  });
});

describe('EC-030: saving what became of a test', () => {
  it.each([
    [2, true],
    [undefined, true],
    [0, false],
  ])('a final status with %s pictures still needs the job: %s', (pictureCount, needsJob) => {
    const { store, record } = setUp({ ...TEST, pictureCount });
    saveTestOutcome(store, record, { status: 'sent' });
    expect(store.data(PATH)).toMatchObject({ status: 'sent', needsJob });
    expect(store.data(PATH)).not.toHaveProperty('isDelayed');
  });

  it.each<TestOutcome>([
    { status: 'sent' },
    { status: 'failed', reason: 'refused-by-gmail' },
    { status: 'uncertain', reason: 'run-stopped' },
  ])('EC-045 AC-2: forgets the previewed customer with the result %j', (outcome) => {
    const { store, record } = setUp();
    saveTestOutcome(store, record, outcome);
    expect(store.data(PATH)).toEqual({ ...TEST, ...outcome, ...NOBODY });
  });

  it('EC-045: keeps the previewed customer for another try', () => {
    const { store, record } = setUp();
    saveTestOutcome(store, record, { status: 'waiting' });
    expect(store.data(PATH)).toEqual(TEST);
  });

  it('a waiting test keeps what it needs, and can be delayed', () => {
    const { store, record } = setUp({ ...TEST, pictureCount: 0 });
    saveTestOutcome(store, record, { status: 'waiting', attempts: 0 }, true);
    const expected = { status: 'waiting', attempts: 0, needsJob: true, isDelayed: true };
    expect(store.data(PATH)).toMatchObject(expected);
  });

  it('changes nothing when another run decided, and does not read more than once', () => {
    const { store, record } = setUp();
    store.put(PATH, { status: 'uncertain' });
    const { reads } = store;
    saveTestOutcome(store, record, { status: 'sent' });
    expect(store.data(PATH)).toEqual({ status: 'uncertain' });
    expect(store.reads).toBe(reads + 1);
  });

  it('gives up after 10 tries, with the last problem', () => {
    const { store, record } = setUp();
    let saves = 0;
    const database = {
      ...store.connect(() => {}),
      save: () => {
        saves += 1;
        return { status: 'changed' as const };
      },
    };
    const save = () => saveTestOutcome(database, record, { status: 'sent' });
    expect(save).toThrow(expect.objectContaining({ problem: 'result-not-saved' }));
    expect(saves).toBe(10);
  });

  it('saves only once that a test is delayed', () => {
    const { store, record } = setUp();
    saveDelay(store, record);
    expect(store.data(PATH)).toEqual({ ...TEST, isDelayed: true });
    saveDelay(store, store.read([PATH])[0]!);
    expect(store.writes).toBe(1);
  });
});

describe('EC-030: ending a test', () => {
  const PICTURES = [1, 2, 3].map((number) => `${PATH}/pictures/${number}`);
  const withPictures = (status: unknown) => {
    const { store } = setUp({ ...TEST, status, reason: 'before' });
    for (const path of PICTURES) store.put(path, { alt: path });
    return { store, record: store.read([PATH])[0]! };
  };
  const left = (store: FakeJobDatabase) => store.list(`${PATH}/pictures`).length;

  it.each(['waiting', 'sending'])('keeps one that is "%s"', (status) => {
    const { store, record } = withPictures(status);
    endTest(store, record);
    expect([store.writes, left(store)]).toEqual([0, 3]);
  });

  it.each(['sent', 'failed', 'uncertain'])('deletes the pictures of one that is "%s"', (status) => {
    const { store, record } = withPictures(status);
    endTest(store, record);
    expect(store.data(PATH)).toEqual({ ...TEST, status, reason: 'before', needsJob: false });
    expect(left(store)).toBe(0);
  });

  it.each(['new', undefined])('makes one with the status "%s" uncertain', (status) => {
    const { store, record } = withPictures(status);
    endTest(store, record);
    const expected = { status: 'uncertain', reason: 'run-stopped', needsJob: false, ...NOBODY };
    expect(store.data(PATH)).toEqual({ ...TEST, ...expected });
    expect(left(store)).toBe(0);
  });

  it('deletes nothing when the test was changed meanwhile', () => {
    const { store, record } = withPictures('sent');
    store.put(PATH, { ...TEST, status: 'sent' });
    endTest(store, record);
    expect(left(store)).toBe(3);
    expect(store.data(PATH)).toMatchObject({ needsJob: true });
  });
});
