// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { fakeServices } from '../adapters/fakes/fake-services.ts';
import { CustomersPage } from './CustomersPage.tsx';

afterEach(cleanup);

const open = async (change: (services: ReturnType<typeof fakeServices>) => void) => {
  const services = fakeServices();
  services.customers.erasures.set('code', { customerId: 'ana', done: false });
  change(services);
  render(<CustomersPage services={services} />);
  await screen.findByRole('button', { name: 'Add customer' });
  // Lets the notice finish reading.
  await new Promise((resolve) => setTimeout(resolve, 20));
};
const notice = () => screen.queryByText(/a customer you deleted/)?.textContent;
const text = (reason: string) =>
  `The name and address of a customer you deleted may still be in past campaigns, because ${reason}. They are removed by themselves as soon as an account responds. Sending account in Settings`;

it('EC-045: says that a request waits when no account is connected', async () => {
  await open(() => {});
  expect(notice()).toBe(text('no Gmail account is connected'));
  const link = screen.getByRole('link', { name: 'Sending account in Settings' });
  expect(link.getAttribute('href')).toBe('#/settings');
});

it('EC-045: says that a request waits when no account is responding', async () => {
  await open(({ senders }) => {
    senders.entries = [{ id: 's', email: 's@example.com', lastRunAt: new Date(0), emailsLeft: 1 }];
    senders.chosen = 's';
  });
  expect(notice()).toBe(text('no connected Gmail account is responding'));
});

it.each<[string, (services: ReturnType<typeof fakeServices>) => void]>([
  [
    'an account responds',
    ({ senders, clock }) => {
      senders.entries = [
        { id: 's', email: 's@example.com', lastRunAt: clock.now(), emailsLeft: 1 },
      ];
    },
  ],
  ['nobody is left to erase', ({ customers }) => customers.erasures.clear()],
  [
    'the accounts cannot be read',
    ({ senders }) => {
      senders.offline = true;
    },
  ],
])('EC-045: says nothing when %s', async (_name, change) => {
  await open(change);
  expect(notice()).toBeUndefined();
});
