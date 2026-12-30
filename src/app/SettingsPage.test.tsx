// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { FakeBackups } from '../adapters/fakes/fake-backups.ts';
import { fakeBackupFile } from '../adapters/fakes/fake-records.ts';
import { fakeServices } from '../adapters/fakes/fake-services.ts';
import { SettingsPage } from './SettingsPage.tsx';

afterEach(cleanup);

const NAME = 'Business name';
const ADDRESS = 'Mailing address';
const EMAIL = 'Contact email address';
const PHONE = 'Contact phone number';
const complete = {
  name: 'Sunny Shop',
  address: '1 Example Street\nSampletown',
  email: 'shop@example.com',
  phone: '555 0100',
};

const open = async (saved?: typeof complete) => {
  const services = fakeServices();
  if (saved) await services.business.save(saved);
  render(<SettingsPage services={services} />);
  await screen.findByLabelText(NAME);
  return services;
};
const field = (label: string) => screen.getByLabelText<HTMLInputElement>(label);
const values = () => [NAME, ADDRESS, EMAIL, PHONE].map((label) => field(label).value);
const type = (label: string, text: string) => userEvent.type(field(label), text);
const save = () => userEvent.click(screen.getByRole('button', { name: 'Save' }));
const preview = () => screen.getByRole('region', { name: 'Footer preview' });
const missing = () => {
  const message = screen.queryByRole('region', { name: 'Missing details' });
  return (
    message &&
    within(message)
      .getAllByRole('listitem')
      .map((item) => item.textContent)
  );
};
const alert = () => screen.getByRole('alert').textContent;

it('EC-015 AC-1: saves the details, and shows them when the page opens again', async () => {
  const services = await open();
  expect(values()).toEqual(['', '', '', '']);
  await type(NAME, ' Sunny Shop ');
  await type(ADDRESS, '1 Example Street{Enter}Sampletown');
  await type(PHONE, '555 0100');
  await save();
  expect(screen.getByRole('status').textContent).toBe('The business details were saved.');
  const expected = ['Sunny Shop', '1 Example Street\nSampletown', '', '555 0100'];
  expect(values()).toEqual(expected);
  cleanup();
  render(<SettingsPage services={services} />);
  await screen.findByLabelText(NAME);
  expect(values()).toEqual(expected);
  expect(services.business.reads).toBe(2);
});

it('EC-015 AC-3: says that no email can be sent until the missing details are saved', async () => {
  await open();
  const all = ['Business name', 'Mailing address', 'Contact email address or phone number'];
  expect(screen.getByText(/^No email can be sent yet\./)).toBeTruthy();
  expect(missing()).toEqual(all);
  await type(NAME, 'Sunny Shop');
  await type(ADDRESS, '1 Example Street');
  expect(missing()).toEqual(all);
  await save();
  expect(missing()).toEqual(['Contact email address or phone number']);
  await type(EMAIL, 'shop@example.com');
  expect(missing()).toEqual(['Contact email address or phone number']);
  await save();
  expect(missing()).toBeNull();
  // Emptying a field changes nothing until it is saved.
  await userEvent.clear(field(NAME));
  expect(missing()).toBeNull();
  await save();
  expect(missing()).toEqual(['Business name']);
});

it('EC-015 AC-4: shows the typed text with its line breaks and HTML characters', async () => {
  await open();
  expect(preview().textContent).toContain('The footer is still empty.');
  await type(NAME, 'Sunny Shop');
  await type(ADDRESS, '<b>1 Example Street</b> & Co{Enter}Sampletown');
  const text = 'Sunny Shop\n<b>1 Example Street</b> & Co\nSampletown';
  const footer = within(preview()).getByText((_text, element) => element?.textContent === text);
  // The style sheet shows the line breaks of this class.
  expect(footer.className).toBe('as-typed');
  expect(preview().querySelector('b')).toBeNull();
  expect(screen.queryByText('The footer is still empty.')).toBeNull();
});

it('EC-015 AC-6: refuses an invalid contact email and keeps what was typed', async () => {
  const services = await open(complete);
  await userEvent.clear(field(EMAIL));
  await type(EMAIL, 'shop@example');
  await save();
  expect(alert()).toBe('Please check the email address. It should look like ana@example.com.');
  expect(field(EMAIL).value).toBe('shop@example');
  expect(await services.business.get()).toEqual(complete);
  expect(screen.queryByRole('status')).toBeNull();
});

it.each([
  [NAME, 100, 'The business name can have up to 100 characters.'],
  [ADDRESS, 500, 'The mailing address can have up to 500 characters.'],
  [PHONE, 50, 'The phone number can have up to 50 characters.'],
])('explains that the text in "%s" is too long', async (label, limit, reason) => {
  await open();
  await userEvent.click(field(label));
  await userEvent.paste('a'.repeat(limit + 1));
  await save();
  expect(alert()).toBe(reason);
});

it('does not call newly typed text saved', async () => {
  await open(complete);
  await save();
  expect(screen.getByRole('status')).toBeTruthy();
  await type(NAME, '!');
  expect(screen.queryByRole('status')).toBeNull();
});

it('keeps what was typed when saving fails', async () => {
  const services = await open();
  await type(NAME, 'Sunny Shop');
  services.business.offline = true;
  await save();
  expect(alert()).toContain('internet connection');
  expect(values()).toEqual(['Sunny Shop', '', '', '']);
  expect(missing()).toHaveLength(3);
});

it('EC-042: also shows the sending account', async () => {
  await open();
  const section = screen.getByRole('region', { name: 'Sending account' });
  expect(await within(section).findByText(/^No Gmail account is connected/)).toBeTruthy();
});

it('EC-022: also shows the daily limit', async () => {
  await open();
  const section = screen.getByRole('region', { name: 'Daily limit' });
  const limit = await within(section).findByLabelText<HTMLInputElement>('Emails per day');
  expect(limit.value).toBe('100');
});

it('EC-034: also offers a backup', async () => {
  await open();
  const section = screen.getByRole('region', { name: 'Backup' });
  expect(within(section).getByRole('button', { name: 'Download backup' })).toBeTruthy();
});

describe('EC-035: after a restore', () => {
  const restoreFile = async (backup: FakeBackups) => {
    const file = new File([await fakeBackupFile(backup)], 'backup.json');
    const section = within(screen.getByRole('region', { name: 'Restore from backup' }));
    await userEvent.upload(section.getByLabelText('Backup file'), file);
    await userEvent.click(await section.findByRole('button', { name: 'Restore this backup' }));
    await section.findByText('The backup was restored.');
  };
  const limit = async () =>
    (await screen.findByLabelText<HTMLInputElement>('Emails per day')).value;

  it('AC-1: shows the restored details and daily limit', async () => {
    const services = await open();
    await limit();
    const backup = new FakeBackups();
    backup.records.set('settings/business', complete);
    backup.records.set('settings/sending', { dailyLimit: 70 });
    // The store of the limit reads the same record in the real database.
    services.dailyLimit.saved = 70;
    await restoreFile(backup);
    expect(values()).toEqual(Object.values(complete));
    expect(missing()).toBeNull();
    expect(await limit()).toBe('70');
    // A second one with other details.
    backup.records.set('settings/business', { ...complete, name: 'Rainy Shop' });
    await restoreFile(backup);
    expect(field(NAME).value).toBe('Rainy Shop');
  });

  it('keeps what she is typing when the details did not change', async () => {
    await open(complete);
    await type(NAME, '!');
    const backup = new FakeBackups();
    backup.records.set('groups/loyal', { name: 'Loyal' });
    await restoreFile(backup);
    expect(field(NAME).value).toBe('Sunny Shop!');
  });
});

it('can try again when the details could not be read', async () => {
  const services = fakeServices();
  services.business.offline = true;
  render(<SettingsPage services={services} />);
  expect((await screen.findByRole('alert')).textContent).toContain('internet connection');
  expect(screen.queryByLabelText(NAME)).toBeNull();
  services.business.offline = false;
  await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByLabelText(NAME)).toBeTruthy();
});
