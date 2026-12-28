import { describe, expect, it, vi } from 'vitest';
import {
  checkRows,
  chooseColumns,
  readCustomerFile,
  type Columns,
  type CustomerFile,
} from './customer-file.ts';

const MEGABYTE = 1024 * 1024;
const read = (...parts: BlobPart[]) => readCustomerFile(new Blob(parts));
const utf16 = (text: string) => new Uint8Array(Buffer.from(`\uFEFF${text}`, 'utf16le'));

describe('EC-008 AC-1: reading', () => {
  it('returns the headings, the exact texts and the row numbers', async () => {
    expect(
      await read('Email, Name \n"ana@example.com"," Lopez, ""Ana""\nMaria "\nmia@example.com,Mia'),
    ).toEqual({
      status: 'opened',
      file: {
        headings: ['Email', 'Name'],
        rows: [
          { number: 2, fields: ['ana@example.com', ' Lopez, "Ana"\nMaria '] },
          { number: 3, fields: ['mia@example.com', 'Mia'] },
        ],
        unreadable: false,
      },
    });
  });

  it('leaves out blank rows, but counts them', async () => {
    expect(await read('\nEmail,Name\n\nana@example.com,Ana\n , \nmia@example.com,\n,\n\n')).toEqual(
      {
        status: 'opened',
        file: {
          headings: ['Email', 'Name'],
          rows: [
            { number: 4, fields: ['ana@example.com', 'Ana'] },
            { number: 6, fields: ['mia@example.com', ''] },
          ],
          unreadable: false,
        },
      },
    );
  });
});

it('EC-008 AC-2: reads the same rows with any separator, with or without a byte order mark', async () => {
  const text = (separator: string) =>
    [
      ['Email', 'First name', 'Last name'],
      ['ana@example.com', 'Zoë', '"a,b;c\td"'],
    ]
      .map((fields) => fields.join(separator))
      .join('\r\n');
  const expected = {
    status: 'opened',
    file: {
      headings: ['Email', 'First name', 'Last name'],
      rows: [{ number: 2, fields: ['ana@example.com', 'Zoë', 'a,b;c\td'] }],
      unreadable: false,
    },
  };
  for (const separator of [',', ';', '\t']) {
    expect(await read(text(separator))).toEqual(expected);
    expect(await read('\uFEFF', text(separator))).toEqual(expected);
    expect(await read(utf16(text(separator)))).toEqual(expected);
  }
});

it('notices letters from an older Windows text format', async () => {
  const result = await read('Email,Name\nzoe@example.com,Zo', Uint8Array.of(0xeb));
  expect(result).toEqual({
    status: 'opened',
    file: {
      headings: ['Email', 'Name'],
      rows: [{ number: 2, fields: ['zoe@example.com', 'Zo\uFFFD'] }],
      unreadable: true,
    },
  });
});

describe('EC-008 AC-7: refusals', () => {
  it.each([
    ['an empty file', '', { status: 'empty' }],
    ['only a byte order mark', '\uFEFF', { status: 'empty' }],
    ['only blank rows', '\n,,\n  \n', { status: 'empty' }],
    ['only headings', 'Email,Name\n\n', { status: 'only-headings' }],
    ['a file that is not text', 'PK\u0003\u0004\0\0', { status: 'not-text' }],
    ['an open quotation mark', 'Email\na@example.com\n"b\nc', { status: 'open-quote', row: 3 }],
    ['an open quotation mark in the headings', '"Email\nana', { status: 'open-quote', row: 1 }],
  ])('refuses %s', async (_, text, refusal) => {
    expect(await read(text)).toEqual(refusal);
  });

  it.each([
    [
      'a small PDF',
      [
        '%PDF-1.4\n',
        Uint8Array.of(0x25, 0xe2, 0xe3, 0xcf, 0xd3, 1, 2, 3),
        '\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF',
      ],
    ],
    [
      'bytes without a zero',
      [Uint8Array.from({ length: 400 }, (_, index) => ((index * 73) % 255) + 1)],
    ],
  ])('refuses %s as not text', async (_, parts) => {
    expect((await read(...parts)).status).toBe('not-text');
  });

  it('refuses a PDF without control characters, but not a text that mentions one', async () => {
    expect(await read('%PDF-1.4\n1 0 obj\nendobj')).toEqual({ status: 'not-text' });
    expect((await read('Email,Note\nana@example.com,\n%PDF-,x')).status).toBe('opened');
  });

  it('opens older Windows text with tabs and every kind of line end', async () => {
    const result = await read(
      'Email\tName\r\nzoe@example.com\t"Zo',
      Uint8Array.of(0xeb),
      '\v\f"\r',
    );
    expect(result).toEqual({
      status: 'opened',
      file: {
        headings: ['Email', 'Name'],
        rows: [{ number: 2, fields: ['zoe@example.com', 'Zo\uFFFD\v\f'] }],
        unreadable: true,
      },
    });
  });

  it.each([0, 8, 14, 31])('refuses the control character %i as not text', async (code) => {
    expect(await read('Email\nana@example.com', Uint8Array.of(code))).toEqual({
      status: 'not-text',
    });
  });

  it('refuses more than 5 MB without reading it', async () => {
    const arrayBuffer = vi.fn<() => Promise<ArrayBuffer>>();
    expect(await readCustomerFile({ size: 5 * MEGABYTE + 1, arrayBuffer })).toEqual({
      status: 'too-large',
    });
    expect(arrayBuffer).not.toHaveBeenCalled();
    const start = 'Email\nana@example.com\n';
    const largest = await read(start, ' '.repeat(5 * MEGABYTE - start.length));
    expect(largest.status).toBe('opened');
  });

  it('refuses more than 10,000 rows', async () => {
    const rows = (count: number) => `Email\n${'ana@example.com\n'.repeat(count)}`;
    expect((await read(rows(10_000))).status).toBe('opened');
    expect(await read(rows(10_001))).toEqual({ status: 'too-many-rows' });
  });
});

describe('EC-008 AC-3: choosing columns', () => {
  it.each([
    [
      ['E-mail', 'First Name', 'Surname'],
      [0, 1, 2, undefined],
    ],
    [
      ['Phone', 'LAST_NAME', 'given name', 'Email Address', 'Subscription status'],
      [3, 2, 1, 4],
    ],
    [
      ['Email 1', 'Email 2', 'Status', 'Status'],
      [0, undefined, undefined, 2],
    ],
    [
      ['Kontakt', 'Vorname', ''],
      [undefined, undefined, undefined, undefined],
    ],
  ])('recognizes %j', (headings, [email, firstName, lastName, status]) => {
    expect(chooseColumns(headings)).toEqual({ email, firstName, lastName, status });
  });

  it('takes the subscription status of the email address, not of the phone', async () => {
    const result = await read(
      'First Name,Last Name,Phone Subscription Status,Email Address,Email Subscription Status\n' +
        'Ana,Lopez,Subscribed,ana@example.com,Unsubscribed\n' +
        'Mia,Stone,Unsubscribed,mia@example.com,Never subscribed\n',
    );
    const { file } = result as Extract<typeof result, { status: 'opened' }>;
    const columns = chooseColumns(file.headings);
    expect(columns).toEqual({ email: 3, firstName: 0, lastName: 1, status: 4 });
    expect(checkRows(file, columns).ready.map(({ status }) => status)).toEqual([
      'Unsubscribed',
      'Never subscribed',
    ]);
  });
});

describe('checking rows', () => {
  const COLUMNS: Columns = { email: 0, firstName: 1, lastName: 2, status: 3 };
  const file = (...rows: string[][]): CustomerFile => ({
    headings: ['Email', 'First', 'Last', 'Status'],
    rows: rows.map((fields, index) => ({ number: index + 2, fields })),
    unreadable: false,
  });

  it('EC-008 AC-5: separates 3 good rows from 2 with a mistake', () => {
    const rows = file(
      [' ANA@example.com ', ' Ana ', 'Lopez', ' Unsubscribed '],
      [' ', 'Mia', '', ''],
      ['ana@', 'Zoe', '', ''],
      ['mia@example.com', '', '', ''],
      ['zoe@example.com', 'Zoë', '', 'Subscribed'],
    );
    expect(checkRows(rows, COLUMNS)).toEqual({
      ready: [
        {
          number: 2,
          email: 'ana@example.com',
          firstName: 'Ana',
          lastName: 'Lopez',
          status: ' Unsubscribed ',
        },
        { number: 5, email: 'mia@example.com', firstName: '', lastName: '', status: '' },
        {
          number: 6,
          email: 'zoe@example.com',
          firstName: 'Zoë',
          lastName: '',
          status: 'Subscribed',
        },
      ],
      problems: [
        { number: 3, reason: 'no-address', email: ' ', status: '' },
        { number: 4, reason: 'invalid-address', email: 'ana@', status: '' },
      ],
    });
  });

  it('EC-008 AC-4: uses the chosen columns, and leaves out the others', () => {
    const rows = file(['Ana', 'x', 'ana@example.com', 'y']);
    const columns = { email: 2, firstName: 0, lastName: undefined, status: undefined };
    expect(checkRows(rows, columns).ready).toEqual([
      { number: 2, email: 'ana@example.com', firstName: 'Ana', lastName: '', status: '' },
    ]);
  });

  it('accepts too few fields and empty extra ones, but not extra texts', () => {
    const rows = file(
      ['ana@example.com'],
      ['mia@example.com', 'Mia', '', '', '', ' '],
      ['zoe@example.com', 'Stone', ' Zoe', '', 'Subscribed'],
    );
    const { ready, problems } = checkRows(rows, COLUMNS);
    expect(ready).toEqual([
      { number: 2, email: 'ana@example.com', firstName: '', lastName: '', status: '' },
      { number: 3, email: 'mia@example.com', firstName: 'Mia', lastName: '', status: '' },
    ]);
    expect(problems).toEqual([
      { number: 4, reason: 'too-many-fields', email: 'zoe@example.com', status: '' },
    ]);
  });

  it('EC-009: keeps the exact status of a row with a problem', () => {
    const rows = file(
      ['ana@example.com', 'a'.repeat(101), '', ' UNSUBSCRIBED '],
      ['', 'Mia', '', 'Unsubscribed'],
      ['zoe@example.com', 'Zoe', '', 'Unsubscribed', 'x'],
    );
    expect(checkRows(rows, COLUMNS).problems).toEqual([
      { number: 2, reason: 'name-too-long', email: 'ana@example.com', status: ' UNSUBSCRIBED ' },
      { number: 3, reason: 'no-address', email: '', status: 'Unsubscribed' },
      { number: 4, reason: 'too-many-fields', email: 'zoe@example.com', status: 'Unsubscribed' },
    ]);
  });

  it('reports a name that could not be saved', () => {
    const rows = file(['ana@example.com', 'a'.repeat(101)], ['mia@example.com', 'a'.repeat(100)]);
    const { ready, problems } = checkRows(rows, COLUMNS);
    expect(ready.map(({ number }) => number)).toEqual([3]);
    expect(problems).toEqual([
      { number: 2, reason: 'name-too-long', email: 'ana@example.com', status: '' },
    ]);
  });
});
