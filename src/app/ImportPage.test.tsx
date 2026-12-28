// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ImportPage } from './ImportPage.tsx';

afterEach(cleanup);

const input = () => screen.getByLabelText<HTMLInputElement>('Customer file (CSV)');
const fileWith = (text: string, name = 'customers.csv') => new File([text], name);
const open = async (text: string, name?: string) => {
  render(<ImportPage />);
  await userEvent.upload(input(), fileWith(text, name));
};
const summary = async () => (await screen.findByText(/ready\. /)).textContent;
const problems = () =>
  within(screen.getByRole('list', { name: 'Rows with a problem' }))
    .getAllByRole('listitem')
    .map(({ textContent }) => textContent);
const table = () =>
  within(screen.getByRole('table'))
    .getAllByRole('row')
    .map((row) => [...row.children].map(({ textContent }) => textContent));
const HEADINGS = ['Row', 'Email address', 'First name', 'Last name', 'Status'];
const select = (label: string) => screen.getByRole<HTMLSelectElement>('combobox', { name: label });
const chosen = () =>
  HEADINGS.slice(1).map((label) => select(label).selectedOptions[0]?.textContent);

it('EC-008 AC-5: shows 3 ready rows, and 2 problem rows with their number and reason', async () => {
  await open(
    'E-mail,First Name,Surname,Status\n' +
      'ANA@example.com,Ana,Lopez,Subscribed\n,Mia,,\nana@,Zoe,,\nmia@example.com,Mia,,\nzoe@example.com,,,\n',
  );
  expect(await summary()).toBe('3 rows are ready. 2 rows have a problem.');
  expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('customers.csv');
  expect(chosen()).toEqual(['E-mail', 'First Name', 'Surname', 'Status']);
  expect(problems()).toEqual([
    'Row 3: There is no email address.',
    'Row 4: “ana@” is not a complete email address.',
  ]);
  expect(table()).toEqual([
    HEADINGS,
    ['2', 'ana@example.com', 'Ana', 'Lopez', 'Subscribed'],
    ['5', 'mia@example.com', 'Mia', '', ''],
    ['6', 'zoe@example.com', '', '', ''],
  ]);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByText(/^These are the first/)).toBeNull();
});

it('explains the other problems, and shows no table without ready rows', async () => {
  await open(`Email,First name\nana@example.com,Lopez,Ana\nmia@example.com,${'a'.repeat(101)}`);
  expect(await summary()).toBe('0 rows are ready. 2 rows have a problem.');
  expect(problems()).toEqual([
    'Row 2: There are more fields than headings. Check this row for an extra comma or semicolon.',
    'Row 3: A name can have up to 100 characters.',
  ]);
  expect(screen.queryByRole('table')).toBeNull();
});

it('EC-008 AC-4: uses the columns that the owner chooses', async () => {
  await open('Kontakt,Vorname\nana@example.com,Ana');
  expect((await screen.findByRole('status')).textContent).toBe(
    'Choose the column that holds the email addresses.',
  );
  expect(chosen()).toEqual([
    'Choose a column',
    'Not in this file',
    'Not in this file',
    'Not in this file',
  ]);
  expect(screen.queryByRole('table')).toBeNull();

  await userEvent.selectOptions(select('Email address'), 'Kontakt');
  await userEvent.selectOptions(select('First name'), 'Vorname');
  expect(await summary()).toBe('1 row is ready. 0 rows have a problem.');
  expect(table()).toEqual([HEADINGS, ['2', 'ana@example.com', 'Ana', '', '']]);
  expect(screen.queryByRole('list')).toBeNull();

  await userEvent.selectOptions(select('First name'), 'Not in this file');
  expect(table()).toEqual([HEADINGS, ['2', 'ana@example.com', '', '', '']]);
  await userEvent.selectOptions(select('Email address'), 'Vorname');
  expect(await summary()).toBe('0 rows are ready. 1 row has a problem.');
});

it('tells columns with the same heading or none apart', async () => {
  await open('Email,Email,,Name\na@example.com,b@example.com,,Ana');
  await summary();
  const options = [...select('Email address').options].map(({ textContent }) => textContent);
  expect(options).toEqual([
    'Choose a column',
    'Email (column 1)',
    'Email (column 2)',
    'Column 3',
    'Name',
  ]);
  expect(table()[1]).toEqual(['2', 'a@example.com', '', '', '']);
  await userEvent.selectOptions(select('Email address'), 'Email (column 2)');
  expect(table()[1]).toEqual(['2', 'b@example.com', '', '', '']);
});

it('shows the first 20 ready rows, but every problem row', async () => {
  const rows = Array.from({ length: 1100 }, (_, index) => `c${index}@example.com`);
  await open(['Email', ...rows, ...Array<string>(30).fill('ana@')].join('\n'));
  expect(await summary()).toBe('1,100 rows are ready. 30 rows have a problem.');
  expect(screen.getByText('These are the first 20.')).toBeTruthy();
  expect(table()).toHaveLength(21);
  expect(table()[20]).toEqual(['21', 'c19@example.com', '', '', '']);
  expect(problems()).toHaveLength(30);
});

it('warns about unreadable letters', async () => {
  await open('Email,First name\nzoe@example.com,Zo\uFFFD');
  expect((await screen.findByRole('alert')).textContent).toBe(
    'Some letters in this file could not be read. They are shown as “\uFFFD”. In your spreadsheet program, save the list as “CSV UTF-8” and choose that file.',
  );
  expect(await summary()).toBe('1 row is ready. 0 rows have a problem.');
});

describe('EC-008 AC-7: refused files', () => {
  const large = `Email\n${'ana@example.com\n'.repeat(10_001)}`;
  it.each([
    ['empty', '', 'This file is empty.'],
    ['headings', 'Email,Name', 'This file has headings, but no customers below them.'],
    [
      'too large',
      'a'.repeat(5 * 1024 * 1024 + 1),
      'This file is larger than 5 MB. Split it into smaller files.',
    ],
    [
      'not text',
      'PK\0',
      'This is not a CSV file. In your spreadsheet program, save the list as “CSV UTF-8” and choose that file.',
    ],
    ['too many rows', large, 'This file has more than 10,000 rows. Split it into smaller files.'],
    [
      'open quotation mark',
      'Email\n"ana@example.com',
      'A quotation mark (") in row 2 is never closed, so the rows after it cannot be read. Correct that row and choose the file again.',
    ],
  ])('explains: %s', async (_, text, message) => {
    await open(text);
    expect((await screen.findByRole('alert')).textContent).toBe(message);
    expect(screen.queryByRole('combobox')).toBeNull();
  });
});

describe('choosing a file', () => {
  it('replaces the preview and the chosen columns with those of the next file', async () => {
    await open('Kontakt\nana@example.com');
    await screen.findByRole('status');
    await userEvent.selectOptions(select('Email address'), 'Kontakt');
    await userEvent.upload(input(), fileWith('Name,Email\nMia,mia@example.com', 'new.csv'));
    expect(await screen.findByRole('heading', { name: 'new.csv' })).toBeTruthy();
    expect(chosen()[0]).toBe('Email');
    expect(table()[1]).toEqual(['2', 'mia@example.com', '', '', '']);
  });

  it('forgets the last choice, so that a corrected file can be chosen again', () => {
    render(<ImportPage />);
    const reset = vi.spyOn(input(), 'value', 'set');
    fireEvent.click(input());
    expect(reset).toHaveBeenCalledExactlyOnceWith('');
  });

  it('keeps the preview when no other file is chosen', async () => {
    await open('Email\nana@example.com');
    await summary();
    fireEvent.change(input(), { target: { files: [] } });
    expect(table()).toHaveLength(2);
  });

  it('can try again when the file cannot be read', async () => {
    const file = fileWith('Email\nana@example.com');
    vi.spyOn(file, 'arrayBuffer').mockRejectedValueOnce(new Error('ana@example.com'));
    render(<ImportPage />);
    await userEvent.upload(input(), file);
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Something went wrong. Reload the page and try again.',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await summary()).toBe('1 row is ready. 0 rows have a problem.');
  });
});
