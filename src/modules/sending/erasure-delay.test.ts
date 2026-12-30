import { describe, expect, it } from 'vitest';
import { fakeServices } from '../../adapters/fakes/fake-services.ts';
import { addCustomer } from '../contacts/customers.ts';
import { checkErasureDelay } from './erasure-delay.ts';

const MINUTE = 60_000;
/** Accounts whose last run was this many minutes ago. */
const setUp = async (minutes: number[], isDeleted = true) => {
  const services = fakeServices();
  const { customers, senders, clock } = services;
  senders.entries = minutes.map((ago, index) => ({
    ...{ id: `s${index}`, email: `s${index}@example.com`, emailsLeft: 0 },
    lastRunAt: new Date(clock.now().getTime() - ago * MINUTE),
  }));
  senders.chosen = 's0';
  const typed = { email: 'ana@example.com', firstName: 'Ana', lastName: 'Lopez' };
  const added = await addCustomer(services, typed);
  if (added.status === 'added' && isDeleted) await customers.remove(added.customer);
  return services;
};

describe('EC-045: whether a deleted customer stays in the campaigns for now', () => {
  it.each([
    ['nobody is connected', [], 'not-connected'],
    ['the only account does not respond', [61], 'not-responding'],
    ['no account responds', [61, 90], 'not-responding'],
    ['the only account responds', [60], undefined],
    ['only an account that is not chosen responds', [90, 5], undefined],
  ])('when %s', async (_name, minutes, expected) => {
    expect(await checkErasureDelay(await setUp(minutes))).toBe(expected);
  });

  it('reads no account when there is nobody to erase', async () => {
    const services = await setUp([], false);
    expect(await checkErasureDelay(services)).toBeUndefined();
    expect(services.senders.reads).toBe(0);
  });

  it('says nothing after everybody was erased', async () => {
    const services = await setUp([]);
    const [[code, request]] = [...services.customers.erasures] as [
      [string, { customerId: string; done: boolean }],
    ];
    services.customers.erasures.set(code, { ...request, done: true });
    expect(await checkErasureDelay(services)).toBeUndefined();
  });
});
