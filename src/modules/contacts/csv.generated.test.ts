/** Made-up files with difficult texts in many combinations. They are the same in every run. */
import { expect, it } from 'vitest';
import { readCsv } from './csv.ts';
import { readCustomerFile } from './customer-file.ts';

const FILES = 1000;
const SEPARATORS = [',', ';', '\t'];
const PARTS = [
  ...['ana@example.com', 'mia@example.org', 'Ana', 'Zoë', 'Email', '<b>', ' '],
  ...[',', ';', '\t', ', ', '; ', '"', '\n', '\r\n'],
];

const numbers = (seed: number) => {
  let state = seed;
  return (below: number) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
    return Math.floor((state / 2 ** 32) * below);
  };
};
const maker = (seed: number) => {
  const random = numbers(seed);
  const pick = (all: string[]) => all[random(all.length)]!;
  const some = <T>(least: number, most: number, make: () => T) =>
    Array.from({ length: least + random(most - least + 1) }, make);
  const text = () => some(0, 7, () => pick(PARTS)).join('');
  /** Sometimes with a field too few or too many. */
  const rows = (columns: number, least: number) =>
    some(least, 5, () => some(Math.max(1, columns - 1), columns + 1, text));
  return { pick, some, rows, random };
};
const quote = (field: string) => `"${field.replaceAll('"', '""')}"`;
const quoteIf = (special: RegExp) => (field: string) =>
  special.test(field) ? quote(field) : field;
const fields = (text: string) => readCsv(text).map((record) => record.fields);

it('EC-008 AC-1, AC-2: reads equal texts with each separator, whatever the rows contain', () => {
  const { pick, some, rows, random } = maker(8);
  const plain = ['Name', 'Kontakt', 'Email', 'E-mail', 'Town'];
  const mixed = ['Name, first', 'Notes; tags', 'a\tb', 'Email, work; x', 'x,"y";z', 'a\nb, c'];
  for (let file = 0; file < FILES; file += 1) {
    const headings = some(2, 5, () => pick(random(3) ? plain : mixed));
    const all = rows(headings.length, 1);
    const lineEnd = pick(['\n', '\r\n']);
    for (const separator of SEPARATORS) {
      const write = quoteIf(new RegExp(`[${separator}"\r\n]`));
      const lines = [headings.map(quoteIf(/[,;\t"\n]/)), ...all.map((row) => row.map(write))];
      const text = lines.map((line) => line.join(separator) + lineEnd).join('');
      expect(fields(text), text).toEqual([headings, ...all]);
    }
  }
});

it('EC-008 AC-8: uses the separator that gives an address heading, whatever the rows contain', () => {
  const { pick, some, rows, random } = maker(9);
  for (let file = 0; file < FILES; file += 1) {
    const separator = pick(SEPARATORS);
    const others = SEPARATORS.filter((other) => other !== separator);
    const word = () => pick(['Name', 'first', 'Town', 'tags']);
    const headings = some(1, 3, () => `${word()}${pick(others)}${word()}${pick(others)}${word()}`);
    const address = pick(['Email', 'E-mail', 'Email address', 'E-Mail 1', 'MAIL', ' email ']);
    headings.splice(random(headings.length + 1), 0, address);
    const all = [headings, ...rows(headings.length, 0)];
    const write = quoteIf(new RegExp(`[${separator}"\r\n]`));
    const text = all.map((row) => `${row.map(write).join(separator)}\n`).join('');
    expect(fields(text), text).toEqual(all);
  }
});

it('EC-008 AC-8: reads the example of the ticket, also with a byte order mark', async () => {
  for (const mark of ['', '\uFEFF']) {
    const source = new Blob([mark, 'Email;Name, first\nana@example.com\n']);
    expect(await readCustomerFile(source)).toEqual({
      status: 'opened',
      file: {
        headings: ['Email', 'Name, first'],
        rows: [{ number: 2, fields: ['ana@example.com'] }],
        unreadable: false,
      },
    });
  }
});

it.each([
  ['a PNG picture', [0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13]],
  ['a JPEG picture', [0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46]],
  ['an old Excel file', [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]],
  ['a ZIP or new Excel file', [0x50, 0x4b, 3, 4, 20, 0, 6, 0]],
])('EC-008 AC-7: refuses %s as not text', async (_, bytes) => {
  const source = new Blob([Uint8Array.from(bytes)]);
  expect(await readCustomerFile(source)).toEqual({ status: 'not-text' });
});

it('EC-008: reads a difficult file of almost 5 MB in a reasonable time', async () => {
  const long = '""'.repeat(2_600_000);
  const result = await readCustomerFile(
    new Blob([`Email;Name, first\nana@example.com;"${long}"\n`]),
  );
  expect(result.status === 'opened' && result.file.rows[0]?.fields[1]).toHaveLength(2_600_000);
});
