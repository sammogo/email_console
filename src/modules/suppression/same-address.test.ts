import { describe, expect, it } from 'vitest';
import { applyChoices, combineRows, fillNames, type Choice, type FileRow } from './same-address.ts';

/** Rows for one address, numbered from 2 as in a spreadsheet program. */
const rowsFor = (...names: [firstName: string, lastName?: string][]): FileRow[] =>
  names.map(([firstName, lastName = ''], index) => ({
    number: index + 2,
    email: 'ana@example.com',
    firstName,
    lastName,
    status: '',
  }));
const customer = (rows: number, firstName: string, lastName = '') => ({
  email: 'ana@example.com',
  rows: Array.from({ length: rows }, (_, index) => index + 2),
  statuses: Array<string>(rows).fill(''),
  firstName,
  lastName,
});
const conflict = (rows: number, ...names: [firstName: string, lastName: string][]) => ({
  email: 'ana@example.com',
  rows: Array.from({ length: rows }, (_, index) => index + 2),
  statuses: Array<string>(rows).fill(''),
  names: names.map(([firstName, lastName]) => ({ firstName, lastName })),
});

describe('EC-009 AC-1: names that differ only in capitals or spaces', () => {
  it('combines two spellings of an address and a name into one customer', () => {
    const rows: FileRow[] = [
      { number: 2, email: 'ana@example.com', firstName: 'Ana', lastName: '', status: '' },
      { number: 5, email: ' ANA@example.com', firstName: 'ANA ', lastName: '', status: '' },
    ];
    expect(combineRows(rows)).toEqual([
      {
        email: 'ana@example.com',
        rows: [2, 5],
        statuses: ['', ''],
        firstName: 'Ana',
        lastName: '',
      },
    ]);
  });

  it.each([
    [['ANA', 'Ana'], 'Ana'],
    [['ana', 'Ana'], 'Ana'],
    [['ana', 'ANA', ' Ana ', 'AnA'], 'Ana'],
    [['ANA', 'ana'], 'ANA'],
    [['ana', 'ANA'], 'ana'],
    [['MARY ANN', 'Mary Ann', 'maryann'], 'Mary Ann'],
    [['Mary\u00a0Ann', 'Mary  Ann'], 'Mary\u00a0Ann'],
    // The same letter, saved in one part or in two.
    [['Zo\u00eb', 'Zoe\u0308'], 'Zo\u00eb'],
  ])('uses the best spelling of %j', (names, best) => {
    const rows = rowsFor(...names.map((name): [string] => [name]));
    expect(combineRows(rows)).toEqual([customer(names.length, best)]);
  });

  it('chooses the spelling of the first and last name separately', () => {
    expect(combineRows(rowsFor(['Ana', 'LOPEZ'], ['ANA', 'Lopez']))).toEqual([
      customer(2, 'Ana', 'Lopez'),
    ]);
  });
});

describe('EC-009 AC-2: missing names', () => {
  it.each<[string, [string, string?][], string, string]>([
    ['the last name of the first row', [['Ana', 'Lopez'], ['Ana']], 'Ana', 'Lopez'],
    ['the last name of the second row', [['Ana'], ['Ana', 'Lopez']], 'Ana', 'Lopez'],
    ['the only name', [[' '], ['Ana'], ['']], 'Ana', ''],
    ['a first and a last name', [['Ana'], ['', 'Lopez']], 'Ana', 'Lopez'],
    ['nothing when no row has a name', [[''], ['']], '', ''],
  ])('keeps %s', (_, names, firstName, lastName) => {
    expect(combineRows(rowsFor(...names))).toEqual([customer(names.length, firstName, lastName)]);
  });
});

describe('EC-009 AC-3: conflicts', () => {
  it('reports both names and chooses none', () => {
    expect(combineRows(rowsFor(['Ana'], ['Mia']))).toEqual([conflict(2, ['Ana', ''], ['Mia', ''])]);
  });

  it('reports the same first name with different last names', () => {
    expect(combineRows(rowsFor(['Ana', 'Lopez'], ['Ana', 'Stone']))).toEqual([
      conflict(2, ['Ana', 'Lopez'], ['Ana', 'Stone']),
    ]);
  });

  it('offers each name once, in its best spelling and its fullest form', () => {
    const rows = rowsFor(['ANA'], ['Mia'], [''], ['Ana', 'Lopez'], ['mia'], ['', 'lopez']);
    expect(combineRows(rows)).toEqual([conflict(6, ['Mia', ''], ['Ana', 'Lopez'])]);
  });

  it('offers a last name that belongs to none of the others', () => {
    expect(combineRows(rowsFor(['Ana'], ['Mia'], ['', 'Lopez']))).toEqual([
      conflict(3, ['Ana', ''], ['Mia', ''], ['', 'Lopez']),
    ]);
  });
});

describe('EC-010 AC-6: filling in the names of a saved customer', () => {
  it.each([
    ['Ana', '', 'ANA', 'Lopez', 'Ana', 'Lopez'],
    ['', 'Lopez', 'Ana', 'LOPEZ', 'Ana', 'Lopez'],
    ['', '', 'Mia', 'Stone', 'Mia', 'Stone'],
    ['Ana', '', '', 'Lopez', 'Ana', 'Lopez'],
    ['', 'Lopez', 'Ana', '', 'Ana', 'Lopez'],
    ['Ana', '', 'Mia', 'Stone', 'Ana', ''],
    ['', 'Lopez', 'Mia', 'Stone', '', 'Lopez'],
    ['Ana', 'Lopez', 'Mia', 'Stone', 'Ana', 'Lopez'],
    ['Ana', 'Lopez', '', '', 'Ana', 'Lopez'],
  ])(
    '"%s" "%s" with "%s" "%s" in the file becomes "%s" "%s"',
    (first, last, fileFirst, fileLast, firstName, lastName) => {
      const saved = { firstName: first, lastName: last };
      const file = { firstName: fileFirst, lastName: fileLast };
      expect(fillNames(saved, file)).toEqual({ firstName, lastName });
    },
  );
});

describe('combining a file', () => {
  const row = (number: number, email: string, firstName: string, status: string): FileRow => ({
    number,
    email,
    firstName,
    lastName: '',
    status,
  });
  const combined = combineRows([
    row(2, 'mia@example.com', 'Mia', 'Subscribed'),
    row(3, 'info@example.org', 'Ana', 'Subscribed'),
    row(4, 'zoe@example.com', 'Zoe', ''),
    row(6, 'mia@example.com', 'Mia', ' UNSUBSCRIBED '),
    row(7, 'info@example.org', 'Mia', 'Unsubscribed'),
  ]);
  const mia = {
    email: 'mia@example.com',
    rows: [2, 6],
    statuses: ['Subscribed', ' UNSUBSCRIBED '],
    firstName: 'Mia',
    lastName: '',
  };
  const zoe = {
    email: 'zoe@example.com',
    rows: [4],
    statuses: [''],
    firstName: 'Zoe',
    lastName: '',
  };
  const info = {
    email: 'info@example.org',
    rows: [3, 7],
    statuses: ['Subscribed', 'Unsubscribed'],
  };
  const open = {
    ...info,
    names: [
      { firstName: 'Ana', lastName: '' },
      { firstName: 'Mia', lastName: '' },
    ],
  };
  const choose = (...choices: [string, Choice][]) => applyChoices(combined, new Map(choices));

  it('keeps the order, other addresses and the exact status of every row', () => {
    expect(combined).toEqual([mia, open, zoe]);
    expect(combineRows([])).toEqual([]);
  });

  it('leaves a conflict open without a choice for its address', () => {
    expect(choose(['mia@example.com', 0])).toEqual({ customers: [mia, zoe], open: [open] });
  });

  it('EC-009 AC-4: uses the chosen name, and keeps every status', () => {
    expect(choose(['info@example.org', 1])).toEqual({
      customers: [mia, { ...info, firstName: 'Mia', lastName: '' }, zoe],
      open: [],
    });
  });

  it.each<[string, Choice]>([
    ['the neutral greeting', 'neutral'],
    ['a choice that does not exist', 2],
  ])('EC-009 AC-5: uses no name for %s, and keeps every status', (_, choice) => {
    expect(choose(['info@example.org', choice])).toEqual({
      customers: [mia, { ...info, firstName: '', lastName: '', neutralGreeting: true }, zoe],
      open: [],
    });
  });
});
