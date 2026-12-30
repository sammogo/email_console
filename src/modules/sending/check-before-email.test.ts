import { describe, expect, it } from 'vitest';
import { FakeClock } from '../../adapters/fakes/fake-clock.ts';
import { FakeJobDatabase, type DatabaseStep } from '../../adapters/fakes/fake-job-database.ts';
import { checkBeforeEmail, isDeleted } from './check-before-email.ts';
import { JobError } from './job-problem.ts';

const AT = new Date('2026-01-05T08:00:00.000Z');
const ana = { email: 'ana@example.com', linkCode: 'code1' };
const UNSUBSCRIBED = { unsubscribedAt: AT, unsubscribedVia: 'owner' };
const BOUNCED = { bouncedAt: AT };
const SHOP = { id: 'shop-id', email: 'shop@example.com' };
/** Null when there is none. */
interface Choice {
  choice?: object | null;
  account?: typeof SHOP | null;
  campaign?: object | null;
}

/** Only what is given is saved. */
const check = (
  saved: { customer?: object; entry?: object; request?: object; erasure?: object },
  email = ana.email,
  { choice = { senderId: SHOP.id }, account = SHOP, campaign = { status: 'running' } }: Choice = {},
  isGone = false,
) => {
  const store = new FakeJobDatabase(new FakeClock());
  if (campaign) store.put('campaigns/one', { ...campaign });
  if (choice) store.put('settings/sender', { ...choice });
  if (saved.customer) store.put('customers/ana-id', { ...saved.customer });
  if (saved.entry) store.put('suppressions/ana-id', { ...saved.entry });
  if (saved.request) store.put('unsubscribes/code1', { ...saved.request });
  if (saved.erasure) store.put('erasures/code1', { ...saved.erasure });
  const steps: DatabaseStep[] = [];
  const database = store.connect((step, moment) => {
    if (moment === 'before') steps.push(step);
  });
  const recipient = { path: 'campaigns/one/recipients/ana-id' };
  try {
    const services = { database, account: account ?? undefined };
    return checkBeforeEmail(services, recipient, { ...ana, email });
  } finally {
    // One call, so that all answers are from the same moment. Only a reason to block her may add one.
    const paths = [
      ...['customers/ana-id', 'suppressions/ana-id', 'unsubscribes/code1'],
      'campaigns/one',
      'settings/sender',
    ];
    expect(steps).toEqual([
      { kind: 'read', paths, changes: [] },
      ...(isGone ? [{ kind: 'read', paths: ['erasures/code1'], changes: [] }] : []),
    ]);
  }
};
const blocked = (reason: string) => ({ status: 'blocked', reason });

describe('EC-043 AC-2, AC-3: the check of the chosen account', () => {
  it.each<[string, Choice]>([
    ['no account is chosen', { choice: null }],
    ['the choice is damaged', { choice: {} }],
    ['another account is chosen', { choice: { senderId: 'other-id' } }],
    ['the address is saved instead of the ID', { choice: { senderId: SHOP.email } }],
    ['the own address is unknown', { account: null }],
    ['the own address is unknown and no account is chosen', { choice: null, account: null }],
    ['the own address is unknown and the choice is damaged', { choice: {}, account: null }],
  ])('allows nobody when %s, and decides nothing about her', (_name, choice) => {
    const notChosen = { status: 'not-chosen' };
    expect(check({ customer: ana }, ana.email, choice)).toEqual(notChosen);
    expect(check({ customer: ana, entry: BOUNCED }, ana.email, choice)).toEqual(notChosen);
    expect(check({ entry: {} }, ana.email, choice)).toEqual(notChosen);
  });
});

describe('EC-032 AC-1, AC-3: the check of the campaign', () => {
  it.each([
    [{ status: 'paused' }],
    [{ status: 'cancelled' }],
    [{ status: 'finished' }],
    [{ status: 'preparing' }],
    [{}],
    [null],
  ])('allows nobody when the campaign is %j, and decides nothing about her', (campaign) => {
    const notRunning = { status: 'not-running' };
    expect(check({ customer: ana }, ana.email, { campaign })).toEqual(notRunning);
    expect(check({ customer: ana, entry: BOUNCED }, ana.email, { campaign })).toEqual(notRunning);
    expect(check({ entry: {} }, ana.email, { campaign })).toEqual(notRunning);
  });

  it('says first that another account is chosen', () => {
    const choice = { campaign: { status: 'paused' }, choice: null };
    expect(check({ customer: ana }, ana.email, choice)).toEqual({ status: 'not-chosen' });
  });
});

describe('EC-045: whether somebody was deleted', () => {
  it.each([
    ['is gone, with a request', null, true, true],
    ['is gone, without a request', null, false, false],
    ['was replaced by somebody with the same address', { linkCode: 'code2' }, true, true],
    ['is a customer', { linkCode: 'code1' }, true, false],
    ['is a damaged customer', { linkCode: 5 }, true, false],
  ])('when she %s', (_name, customer, hasErasure, expected) => {
    const store = new FakeJobDatabase(new FakeClock());
    if (customer) store.put('customers/ana-id', customer);
    if (hasErasure) store.put('erasures/code1', { done: true });
    expect(isDeleted(store, 'campaigns/one/recipients/ana-id', 'code1')).toBe(expected);
    expect(store.reads).toBe(2);
  });
});

describe('EC-028: the check before an email', () => {
  it.each([ana.email, ' Ana@Example.com '])('lets a customer without a block pass', (email) => {
    expect(check({ customer: ana }, email)).toEqual({ status: 'may-receive' });
  });

  it.each([
    ['AC-1: with an open request', { request: { at: AT, applied: false } }, 'unsubscribed'],
    ['AC-1: with an applied request', { request: { at: AT, applied: true } }, 'unsubscribed'],
    ['AC-1: with a damaged request', { request: {} }, 'unsubscribed'],
    ['AC-1: on the list', { entry: UNSUBSCRIBED }, 'unsubscribed'],
    ['AC-1: with both reasons', { entry: { ...UNSUBSCRIBED, ...BOUNCED } }, 'unsubscribed'],
    [
      'AC-1: with a bounce and a request',
      { entry: BOUNCED, request: { at: AT, applied: false } },
      'unsubscribed',
    ],
    [
      'AC-1: with a damaged entry and a request',
      { entry: {}, request: { at: AT, applied: false } },
      'unsubscribed',
    ],
    ['AC-3: who bounced', { entry: BOUNCED }, 'bounced'],
  ])('blocks a customer %s', (_name, saved, reason) => {
    expect(check({ customer: ana, ...saved })).toEqual(blocked(reason));
  });

  it.each([
    ['without another reason', {}, 'customer-gone'],
    ['with a damaged entry', { entry: {} }, 'customer-gone'],
    ['who unsubscribed', { entry: UNSUBSCRIBED }, 'unsubscribed'],
    ['who bounced', { entry: BOUNCED }, 'bounced'],
  ])('AC-3: blocks a deleted customer %s', (_name, saved, reason) => {
    expect(check(saved, undefined, undefined, true)).toEqual(blocked(reason));
  });

  it.each([
    ['unsubscribed', { entry: UNSUBSCRIBED }],
    ['has an open request', { request: { at: AT, applied: false } }],
    ['bounced', { entry: BOUNCED }],
    ['has a damaged entry', { entry: {} }],
  ])(
    'EC-045: says that she was deleted when she also %s, so that she is erased',
    (_name, saved) => {
      const all = { ...saved, erasure: { done: true } };
      expect(check(all, undefined, undefined, true)).toEqual(blocked('customer-deleted'));
    },
  );

  it('EC-045: does not take a damaged customer for a deleted one', () => {
    const saved = { customer: {}, erasure: { done: true }, entry: BOUNCED };
    expect(check(saved)).toEqual(blocked('bounced'));
  });

  it('AC-3: blocks her when somebody else has her address now', () => {
    const saved = { customer: { ...ana, linkCode: 'code2' } };
    expect(check(saved, undefined, undefined, true)).toEqual(blocked('customer-gone'));
  });

  it.each([
    ['nobody has her address', {}],
    ['somebody else has her address', { customer: { ...ana, linkCode: 'code2' } }],
  ])('EC-045 AC-3: knows that she was deleted when %s', (_name, saved) => {
    const erasure = { done: true };
    expect(check({ ...saved, erasure }, undefined, undefined, true)).toEqual(
      blocked('customer-deleted'),
    );
  });

  it('EC-045: ignores a request to erase somebody who is a customer', () => {
    expect(check({ customer: ana, erasure: {} })).toEqual({ status: 'may-receive' });
  });

  it.each([
    ['an empty entry', { customer: ana, entry: {} }],
    ['an entry with a wrong date', { customer: ana, entry: { bouncedAt: 'yesterday' } }],
    ['a customer without a link code', { customer: { email: ana.email } }],
    ['a customer with a strange link code', { customer: { ...ana, linkCode: 5 } }],
  ])('AC-4: never takes %s for "not blocked"', (_name, saved) => {
    expect(() => check(saved)).toThrow(expect.objectContaining({ problem: 'damaged-record' }));
    expect(() => check(saved)).toThrow(JobError);
  });
});
