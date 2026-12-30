// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fakeError } from '../adapters/fakes/fake-error.ts';
import { fakeServices } from '../adapters/fakes/fake-services.ts';
import { MAX_RECORDS, type BackupFile } from '../modules/backup/backup.ts';
import { Backup } from './Backup.tsx';
import { offerFile } from './offer-file.ts';

vi.mock('./offer-file.ts', () => ({ offerFile: vi.fn() }));

const NAME = 'email-console-backup-2026-01-05.json';
const READY = `The backup is ready. Look for ${NAME} in the downloads of this device.`;
const WORKING = 'Making the backup. This can take a few minutes. Keep this page open.';
const NO_FILE = 'No file was made. Your data did not change.';
const BEFORE = /^You deleted a customer, .+ Wait 10 minutes before you download it\.$/;
const AFTER = /^This file can still contain .+ Wait 10 minutes, download a new backup/;
const forget = vi.fn();

beforeEach(() => {
  forget.mockReset();
  vi.mocked(offerFile).mockReset().mockReturnValue({ address: 'blob:one', forget });
});
afterEach(cleanup);

const button = () => screen.getByRole('button', { name: 'Download backup' });
const press = () => userEvent.click(button());
const open = (services = fakeServices()) => ({
  services,
  ...render(<Backup services={services} />),
});
/** Holds back every step until the returned function is called. */
const holdBack = ({ backups }: ReturnType<typeof fakeServices>) => {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  backups.before = () => held;
  return () => release();
};
const message = async () => (await screen.findByRole('status')).textContent;

it('EC-034 AC-6: says that the file must be kept safe, before it is made', () => {
  open();
  const section = screen.getByRole('region', { name: 'Backup' });
  expect(within(section).getByText(/^The file contains customer data/).textContent).toBe(
    'The file contains customer data, such as names and email addresses. Keep it in a safe place.',
  );
});

it('EC-034 AC-1: downloads one file with the data, and offers it again', async () => {
  const { services } = open();
  services.backups.records.set('customers/ana', { linkCode: 'ab', firstName: 'Ana' });
  await press();
  await screen.findByText(READY);
  expect(offerFile).toHaveBeenCalledOnce();
  const [name, parts] = vi.mocked(offerFile).mock.calls[0]!;
  expect(name).toBe(NAME);
  expect((JSON.parse(parts.join('')) as BackupFile).records.customers).toEqual([
    { path: 'customers/ana', data: { linkCode: 'ab', firstName: 'Ana' } },
  ]);
  const link = screen.getByRole<HTMLAnchorElement>('link', { name: 'Save the file again' });
  expect([link.href, link.download]).toEqual(['blob:one', NAME]);
  expect(screen.queryByRole('list')).toBeNull();
  expect(screen.queryByText(/Wait 10 minutes/)).toBeNull();
});

it('EC-034 AC-4: offers no file when reading fails, and can try again', async () => {
  const { services } = open();
  services.backups.stepsLeft = 12;
  await press();
  expect((await screen.findByRole('alert')).textContent).toContain('internet connection');
  expect(screen.getByText(NO_FILE)).toBeTruthy();
  expect(offerFile).not.toHaveBeenCalled();
  expect(screen.queryByRole('link')).toBeNull();
  expect(screen.queryByRole('status')).toBeNull();

  services.backups.problem = fakeError('resource-exhausted');
  await press();
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('free limit'));

  services.backups.stepsLeft = Infinity;
  await press();
  expect(await message()).toBe(READY);
  expect(screen.queryByText(NO_FILE)).toBeNull();
});

it('EC-034 AC-4: an old file is not offered after a new backup failed', async () => {
  const { services } = open();
  await press();
  expect(await message()).toBe(READY);
  services.backups.stepsLeft = 0;
  await press();
  await screen.findByRole('alert');
  expect(screen.queryByRole('link')).toBeNull();
  expect(forget).toHaveBeenCalledOnce();
});

it('EC-034: a double press makes one backup', async () => {
  const { services } = open();
  const release = holdBack(services);
  await userEvent.dblClick(button());
  expect(await message()).toBe(WORKING);
  expect(button().getAttribute('aria-disabled')).toBe('true');
  release();
  await screen.findByText(READY);
  expect(services.backups.steps.filter((step) => step === 'count customers')).toHaveLength(1);
  expect(offerFile).toHaveBeenCalledOnce();
  expect(button().getAttribute('aria-disabled')).toBe('false');
});

it('EC-034: leaving the screen stops the backup, and no file appears', async () => {
  const { services, unmount } = open();
  const release = holdBack(services);
  await press();
  unmount();
  const { length } = services.backups.steps;
  release();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(services.backups.steps).toHaveLength(length);
  expect(offerFile).not.toHaveBeenCalled();
});

it('EC-034: frees the memory of the file after leaving', async () => {
  const { unmount } = open();
  await press();
  await screen.findByText(READY);
  expect(forget).not.toHaveBeenCalled();
  unmount();
  expect(forget).toHaveBeenCalledOnce();
});

it('EC-034 AC-5: names the campaigns whose recipients are left out', async () => {
  const { services } = open();
  const { backups } = services;
  const { records } = backups;
  // At noon, so that it is the same day in most time zones.
  const confirmedAt = new Date('2026-01-02T12:00:00.000Z');
  records.set('campaigns/a', { status: 'finished', name: 'Spring sale', confirmedAt });
  records.set('campaigns/b', { status: 'finished' });
  for (const id of ['a', 'b']) records.set(`campaigns/${id}/recipients/ana`, {});
  // With the 2 settings and 4 records above, this is 2 too many.
  const count = backups.count.bind(backups);
  backups.count = (name) =>
    name === 'suppressions' ? Promise.resolve(MAX_RECORDS - 4) : count(name);
  await press();
  const list = await screen.findByRole('list', { name: 'Campaigns without recipients' });
  const names = within(list).getAllByRole('listitem');
  expect(names.map(({ textContent }) => textContent)).toEqual([
    'Campaign without a name',
    'Spring sale, confirmed on January 2, 2026',
  ]);
  expect(offerFile).toHaveBeenCalledOnce();
});

it('EC-034 AC-5: explains when it does not fit at all, and offers no file', async () => {
  const { services } = open();
  services.backups.count = (name) => Promise.resolve(name === 'customers' ? MAX_RECORDS : 0);
  await press();
  expect((await screen.findByRole('alert')).textContent).toBe(
    'No file was made, because you have too much data for one backup. It can hold 40,000 records. You have 40,002, even without the recipients of finished campaigns. Your data did not change. Ask the person who set up the Email Console for help.',
  );
  expect(offerFile).not.toHaveBeenCalled();
  expect(screen.queryByRole('status')).toBeNull();
});

it.each([
  ['no advice when the file does not name her', '', false],
  ['the advice about this file when it names her', 'Ana', true],
])('EC-034: she is erased after the screen opened: %s', async (_name, firstName, isNamed) => {
  const services = fakeServices();
  services.customers.erasures.set('ab', { customerId: 'ana', done: false });
  open(services);
  await screen.findByText(BEFORE);
  const { records } = services.backups;
  records.set('erasures/ab', { customerId: 'ana', done: true });
  records.set('campaigns/a', { status: 'finished' });
  records.set('campaigns/a/recipients/ana', { linkCode: 'ab', firstName });
  await press();
  await screen.findByText(READY);
  expect(screen.queryByText(BEFORE)).toBeNull();
  expect(screen.queryAllByText(AFTER)).toHaveLength(isNamed ? 1 : 0);
});

it('EC-034: advises to wait while a deleted customer is still being erased', async () => {
  const services = fakeServices();
  services.customers.erasures.set('ab', { customerId: 'ana', done: false });
  services.backups.records.set('erasures/ab', { done: false });
  open(services);
  expect(await screen.findByText(BEFORE)).toBeTruthy();
  await press();
  expect(await screen.findByText(AFTER)).toBeTruthy();
  expect(screen.queryByText(BEFORE)).toBeNull();

  // Ten minutes later.
  services.backups.records.set('erasures/ab', { done: true });
  await press();
  await waitFor(() => expect(offerFile).toHaveBeenCalledTimes(2));
  await screen.findByText(READY);
  expect(screen.queryByText(/Wait 10 minutes/)).toBeNull();
});
