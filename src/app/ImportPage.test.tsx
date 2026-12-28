// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeError } from '../adapters/fakes/fake-error.ts';
import { fakeServices } from '../adapters/fakes/fake-services.ts';
import { addCustomer } from '../modules/contacts/customers.ts';
import { ImportPage } from './ImportPage.tsx';

afterEach(cleanup);

const input = () => screen.getByLabelText<HTMLInputElement>('Customer file (CSV)');
const fileWith = (text: string, name = 'customers.csv') => new File([text], name);
const open = async (text: string, name?: string, services = fakeServices()) => {
  render(<ImportPage services={services} />);
  await userEvent.upload(input(), fileWith(text, name));
  return services;
};
const importButton = () =>
  screen.getByRole<HTMLButtonElement>('button', { name: 'Import customers' });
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

describe('EC-009: rows with the same address', () => {
  const conflict = (email: string) => screen.getByRole('group', { name: email });
  const options = (email: string) =>
    [...conflict(email).querySelectorAll('label')].map(({ textContent }) => textContent);
  const option = (email: string, name: string) =>
    within(conflict(email)).getByRole<HTMLInputElement>('radio', { name });
  const checked = () =>
    screen.getAllByRole<HTMLInputElement>('radio').filter((radio) => radio.checked);
  const openCount = () => screen.getByText(/ a choice\.$/).textContent;
  const neutralForAll = () =>
    screen.getByRole('button', { name: 'Neutral greeting for all remaining' });
  const NEUTRAL = 'Neutral greeting, no name in emails';
  const SHARED =
    'Email,First name,Last name,Status,Nickname\n' +
    'info@example.com,Ana,,Subscribed,Annie\n' +
    'zoe@example.com,ZOE,,,\n' +
    'INFO@example.com,Mia,Stone,Unsubscribed,Mimi\n' +
    'shop@example.org,Eva,,,Evi\n' +
    'zoe@example.com,Zoe,Lopez,,\n' +
    'shop@example.org,Lea,,,Lee\n' +
    'home@home.test,Ida,,,\n' +
    'home@home.test,Ina,,,\n';

  it('AC-1, AC-2: shows one customer without a question, and that nothing is saved yet', async () => {
    await open(
      'Email,First name,Last name,Status\nana@example.com,Ana,,Subscribed\nANA@example.com,ANA ,Lopez,\n' +
        'ana@example.com,,,Unsubscribed\nana@example.com,,,Subscribed',
    );
    expect(await summary()).toBe('4 rows are ready. 0 rows have a problem.');
    expect(table()).toEqual([
      HEADINGS,
      ['2, 3, 4, 5', 'ana@example.com', 'Ana', 'Lopez', 'Subscribed, Unsubscribed'],
    ]);
    expect(screen.getByText('Rows with the same address become one customer.')).toBeTruthy();
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(importButton().disabled).toBe(false);
    expect(screen.getByText('Nothing is saved until you press “Import customers”.').id).toBe(
      importButton().getAttribute('aria-describedby'),
    );
  });

  it('AC-3, AC-7: asks for a name, and shows how many addresses are open', async () => {
    await open(SHARED);
    await summary();
    expect(options('info@example.com')).toEqual(['Ana', 'Mia Stone', 'Neutral greeting']);
    expect(checked()).toEqual([]);
    expect(openCount()).toBe('3 addresses still need a choice.');
    expect(importButton().disabled).toBe(true);
    expect(table()).toEqual([HEADINGS, ['3, 6', 'zoe@example.com', 'Zoe', 'Lopez', '']]);
  });

  it('AC-4, AC-5: shows one customer with the choice, which can be changed', async () => {
    await open(SHARED);
    await summary();
    await userEvent.click(option('info@example.com', 'Mia Stone'));
    expect(checked()).toEqual([option('info@example.com', 'Mia Stone')]);
    expect(openCount()).toBe('2 addresses still need a choice.');
    const zoe = ['3, 6', 'zoe@example.com', 'Zoe', 'Lopez', ''];
    const status = 'Subscribed, Unsubscribed';
    expect(table()).toEqual([HEADINGS, ['2, 4', 'info@example.com', 'Mia', 'Stone', status], zoe]);

    await userEvent.click(option('info@example.com', 'Neutral greeting'));
    expect(checked()).toEqual([option('info@example.com', 'Neutral greeting')]);
    expect(table()).toEqual([HEADINGS, ['2, 4', 'info@example.com', NEUTRAL, status], zoe]);

    await userEvent.click(option('shop@example.org', 'Eva'));
    expect(openCount()).toBe('1 address still needs a choice.');
  });

  it('AC-6: uses the neutral greeting for all remaining, and keeps the other choices', async () => {
    await open(SHARED);
    await summary();
    await userEvent.click(option('shop@example.org', 'Lea'));
    expect(neutralForAll().getAttribute('aria-disabled')).toBe('false');
    await userEvent.click(neutralForAll());
    expect(openCount()).toBe('Every address has a choice.');
    expect(neutralForAll().getAttribute('aria-disabled')).toBe('true');
    expect(document.activeElement).toBe(neutralForAll());
    expect(table().map((cells) => cells[2])).toEqual([
      'First name',
      NEUTRAL,
      'Zoe',
      'Lea',
      NEUTRAL,
    ]);
    expect(importButton().disabled).toBe(false);
  });

  it('forgets the choices when a name column changes, but not when the status column does', async () => {
    await open(SHARED);
    await summary();
    await userEvent.click(option('info@example.com', 'Ana'));
    await userEvent.selectOptions(select('Status'), 'Not in this file');
    expect(checked()).toEqual([option('info@example.com', 'Ana')]);
    await userEvent.selectOptions(select('First name'), 'Nickname');
    expect(options('info@example.com')).toEqual(['Annie', 'Mimi Stone', 'Neutral greeting']);
    expect(checked()).toEqual([]);
    await userEvent.click(option('info@example.com', 'Annie'));
    await userEvent.selectOptions(select('Last name'), 'Not in this file');
    expect(checked()).toEqual([]);
  });

  it('forgets the choices when another file or a corrected one is chosen', async () => {
    await open(SHARED);
    await summary();
    await userEvent.click(option('info@example.com', 'Ana'));
    await userEvent.upload(input(), fileWith(SHARED.replace('Ana', 'Pia')));
    expect(await screen.findByRole('radio', { name: 'Pia', checked: false })).toBeTruthy();
    expect(checked()).toEqual([]);
  });

  it('explains names that look the same', async () => {
    await open(
      'Email,First name,Last name\na@example.com,Ana Maria,\na@example.com,Ana,Maria\n' +
        'a@example.com,,ANA MARIA\na@example.com,Mia,',
    );
    await summary();
    expect(options('a@example.com')).toEqual([
      'Ana Maria (first name: Ana Maria, last name: none)',
      'Ana Maria (first name: Ana, last name: Maria)',
      'ANA MARIA (first name: none, last name: ANA MARIA)',
      'Mia',
      'Neutral greeting',
    ]);
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('also shows the choices for addresses after the first 20 customers', async () => {
    const rows = Array.from({ length: 25 }, (_, index) => `c${index}@example.com,Zoe`);
    await open(
      ['Email,First name', ...rows, 'late@example.com,Ana', 'late@example.com,Mia'].join('\n'),
    );
    await summary();
    expect(table()).toHaveLength(21);
    expect(screen.getByText('These are the first 20.')).toBeTruthy();
    await userEvent.click(option('late@example.com', 'Mia'));
    expect(table()).toHaveLength(22);
    expect(table()[21]).toEqual(['27, 28', 'late@example.com', 'Mia', '', '']);
    expect(
      screen.getByText('These are the first 20, and all addresses with a choice.'),
    ).toBeTruthy();
  });
});

describe('EC-010: importing', () => {
  const result = async () =>
    (await screen.findByText(/^(Import finished|The import st)/)).textContent;
  const press = () => userEvent.click(importButton());
  const THREE =
    'Email,First name,Status\nana@example.com,Ana\nmia@example.com,Mia\nzoe@example.com,Zoe';
  const many = (count: number) =>
    ['Email', ...Array.from({ length: count }, (_, index) => `c${index}@example.com`)].join('\n');
  /** What the browser does when the owner closes the page: true when it asks her first. */
  const asksBeforeClosing = () => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };

  it('AC-1, AC-2: shows what was added, and that nothing changes the second time', async () => {
    const services = await open(THREE);
    await summary();
    expect(services.customers.writes).toBe(0);
    await press();
    expect(await result()).toBe('Import finished: 3 added, 0 updated, 0 unchanged.');
    expect(await services.customers.count()).toBe(3);
    expect(screen.queryByText(/^Nothing is saved/)).toBeNull();
    expect(importButton().getAttribute('aria-describedby')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();

    await press();
    expect(await result()).toBe('Import finished: 0 added, 0 updated, 3 unchanged.');
    expect(services.customers.writes).toBe(6);
  });

  it('AC-5: warns while no status column is chosen, but can still import', async () => {
    const services = await open('Email,Abo\nana@example.com,Unsubscribed');
    await summary();
    const warning = () => screen.queryByText(/^No status column/);
    expect(warning()?.textContent).toBe(
      'No status column is chosen. If your file says who unsubscribed, choose that column first. Otherwise they could get emails again.',
    );
    expect(importButton().getAttribute('aria-describedby')).toBe(
      'status-note elsewhere-note import-note',
    );
    expect(warning()?.id).toBe('status-note');
    await press();
    expect(await result()).toBe('Import finished: 1 added, 0 updated, 0 unchanged.');
    expect(services.suppressions.entries.size).toBe(0);

    await userEvent.selectOptions(select('Status'), 'Abo');
    expect(warning()).toBeNull();
    await press();
    expect(await screen.findByText(/0 added, 1 updated, 0 unchanged/)).toBeTruthy();
    expect(services.suppressions.entries.size).toBe(1);
  });

  it('AC-5: warns about "Unsubscribed" outside the status column, and blocks nobody', async () => {
    const services = await open(
      'Email,Status,Notes,Status\nana@example.com,,Unsubscribed,\n' +
        'mia@example.com,Subscribed,,Unsubscribed\nzoe@example.com,Subscribed,,Subscribed',
    );
    await summary();
    const warning = () => screen.queryByText(/“Unsubscribed” in a column/);
    expect(warning()?.textContent).toBe(
      '2 rows say “Unsubscribed” in a column that is not chosen as the status: “Notes”, “Status (column 4)”. This does not block anyone. If it is about emails, choose that column as the status or correct the file.',
    );
    expect(warning()?.id).toBe('elsewhere-note');
    expect(importButton().getAttribute('aria-describedby')).toBe('elsewhere-note import-note');
    await press();
    expect(await result()).toBe('Import finished: 3 added, 0 updated, 0 unchanged.');
    expect(services.suppressions.entries.size).toBe(0);

    await userEvent.selectOptions(select('Status'), 'Status (column 4)');
    expect(warning()?.textContent).toMatch(/^1 row says “Unsubscribed” .*: “Notes”\. /);
    await userEvent.selectOptions(select('Status'), 'Notes');
    expect(warning()?.textContent).toMatch(
      /^1 row says “Unsubscribed” .*: “Status \(column 4\)”\. /,
    );
  });

  it('AC-5: says how many addresses are blocked, and saves the chosen name', async () => {
    const services = await open(
      'Email,First name,Status\ninfo@example.com,Ana,Subscribed\ninfo@example.com,Mia,Unsubscribed\n' +
        'mia@example.com,Mia,\n',
    );
    await summary();
    expect(importButton().disabled).toBe(true);
    expect(
      screen.getByText(
        '1 address in this file has the status “Unsubscribed”. The import blocks it, which cannot be undone.',
      ),
    ).toBeTruthy();
    await userEvent.click(screen.getByRole('radio', { name: 'Mia' }));
    await press();
    expect(await result()).toBe('Import finished: 2 added, 0 updated, 0 unchanged.');
    const id = await services.sha256('info@example.com');
    expect((await services.customers.get(id))?.firstName).toBe('Mia');
    expect([...services.suppressions.entries.keys()]).toEqual([id]);
  });

  it('AC-5: can block addresses when every row has a problem', async () => {
    const services = await open(
      'Email,Status\nana@example.com,,Unsubscribed\nmia@example.com,,Unsubscribed',
    );
    expect(await summary()).toBe('0 rows are ready. 2 rows have a problem.');
    expect(
      screen.getByText(
        '2 addresses in this file have the status “Unsubscribed”. The import blocks them, which cannot be undone.',
      ),
    ).toBeTruthy();
    await press();
    expect(await result()).toBe('Import finished: 0 added, 0 updated, 0 unchanged.');
    expect(services.suppressions.entries.size).toBe(2);
    expect(await services.customers.count()).toBe(0);
  });

  it('shows the progress, asks before closing, and allows no other choices meanwhile', async () => {
    const services = await open(`${many(200)}\nc1@example.com,`);
    const save = services.customers.saveImport.bind(services.customers);
    const waiting: (() => void)[] = [];
    const saveImport = vi.spyOn(services.customers, 'saveImport').mockImplementation(
      (items) =>
        new Promise((resolve) => {
          waiting.push(() => resolve(save(items)));
        }),
    );
    await summary();
    expect(asksBeforeClosing()).toBe(false);
    act(() => {
      importButton().click();
      importButton().click();
    });
    expect(
      await screen.findByText('Importing… 0 of 200 addresses are done. Keep this page open.'),
    ).toBeTruthy();
    expect(asksBeforeClosing()).toBe(true);
    expect(importButton().getAttribute('aria-disabled')).toBe('true');
    expect(input().disabled).toBe(true);
    expect(select('Email address').closest('fieldset')?.disabled).toBe(true);

    await vi.waitFor(() => expect(waiting).toHaveLength(1));
    waiting[0]!();
    expect(
      await screen.findByText('Importing… 125 of 200 addresses are done. Keep this page open.'),
    ).toBeTruthy();
    await vi.waitFor(() => expect(waiting).toHaveLength(2));
    waiting[1]!();
    expect(await result()).toBe('Import finished: 200 added, 0 updated, 0 unchanged.');
    expect(saveImport).toHaveBeenCalledTimes(2);
    expect(asksBeforeClosing()).toBe(false);
    expect(importButton().getAttribute('aria-disabled')).toBe('false');
    expect(input().disabled).toBe(false);
  });

  it('still asks before closing when another screen is open during the import', async () => {
    const services = await open(THREE);
    let finish = () => undefined as void;
    vi.spyOn(services.customers, 'saveImport').mockReturnValue(
      new Promise((resolve) => {
        finish = () => resolve(['added', 'added', 'added']);
      }),
    );
    await summary();
    await press();
    cleanup();
    expect(asksBeforeClosing()).toBe(true);
    finish();
    await vi.waitFor(() => expect(asksBeforeClosing()).toBe(false));
  });

  it.each([
    [
      'resource-exhausted',
      "Today's free limit is used up. Please try again tomorrow. Nothing was charged.",
    ],
    [
      'unavailable',
      'The Email Console could not be reached. Check your internet connection and try again.',
    ],
  ])('AC-7: says how many were saved when it stops (%s)', async (code, message) => {
    const services = await open(many(1400));
    const save = services.customers.saveImport.bind(services.customers);
    vi.spyOn(services.customers, 'saveImport')
      .mockImplementationOnce(save)
      .mockRejectedValueOnce(fakeError(code));
    await summary();
    await press();
    expect(await result()).toBe(
      'The import stopped. 125 of 1,400 addresses were saved: 125 added, 0 updated, 0 unchanged. You can import the same file again to save the rest. Nobody will be added twice.',
    );
    expect(screen.getByRole('alert').textContent).toBe(message);
    expect(asksBeforeClosing()).toBe(false);

    // From now on, everything can be saved.
    await userEvent.upload(input(), fileWith(many(1400)));
    await summary();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(/^The import stopped/)).toBeNull();
    await press();
    expect(await result()).toBe('Import finished: 1,275 added, 0 updated, 125 unchanged.');
    expect(await services.customers.count()).toBe(1400);
  });

  it('AC-6: uses what is saved when the owner presses the button, not during the preview', async () => {
    const services = await open('Email,First name,Last name\nana@example.com,ANA,Lopez');
    await summary();
    await addCustomer(services, { email: 'ana@example.com', firstName: 'Ana', lastName: '' });
    await press();
    expect(await result()).toBe('Import finished: 0 added, 1 updated, 0 unchanged.');
    expect(await services.customers.list(50)).toMatchObject([
      { firstName: 'Ana', lastName: 'Lopez' },
    ]);
  });

  it('warns when the first row is a customer instead of headings', async () => {
    await open(' Ana@example.com ,Ana\nmia@example.com,Mia');
    expect((await screen.findByRole('alert')).textContent).toBe(
      'The first row of this file holds an email address instead of headings, so that row will not be imported. Add a row with headings above it and choose the file again.',
    );
  });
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
    render(<ImportPage services={fakeServices()} />);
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
    render(<ImportPage services={fakeServices()} />);
    await userEvent.upload(input(), file);
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Something went wrong. Reload the page and try again.',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await summary()).toBe('1 row is ready. 0 rows have a problem.');
  });
});
