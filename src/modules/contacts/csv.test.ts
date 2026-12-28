import { describe, expect, it } from 'vitest';
import { readCsv } from './csv.ts';

const fields = (text: string) => readCsv(text).map((record) => record.fields);

describe('EC-008 AC-1: exact texts', () => {
  it('keeps commas, quotation marks and line breaks inside a quoted field', () => {
    const text =
      'Email,Name,Note\r\n' +
      'ana@example.com,"Lopez, Ana","She said ""hi"", then\r\nleft\nearly"\r\n' +
      'mia@example.com,"""Mia""",""\r\n';
    expect(fields(text)).toEqual([
      ['Email', 'Name', 'Note'],
      ['ana@example.com', 'Lopez, Ana', 'She said "hi", then\r\nleft\nearly'],
      ['mia@example.com', '"Mia"', ''],
    ]);
  });

  it('keeps spaces, and quotation marks in the middle of a field', () => {
    expect(fields('a,b\n Ana "Annie" ,"Ana" Lopez')).toEqual([
      ['a', 'b'],
      [' Ana "Annie" ', 'Ana Lopez'],
    ]);
  });

  it('keeps empty fields, also at the end of the file', () => {
    expect(fields('a,b,c\n,,\n1,,')).toEqual([
      ['a', 'b', 'c'],
      ['', '', ''],
      ['1', '', ''],
    ]);
  });
});

it.each(['\n', '\r\n', '\r'])('ends rows with %j, and keeps blank rows', (lineEnd) => {
  expect(fields(['a,b', '1,2', '', '3,4', ''].join(lineEnd))).toEqual([
    ['a', 'b'],
    ['1', '2'],
    [''],
    ['3', '4'],
  ]);
});

describe('EC-008 AC-2: separators', () => {
  it.each([',', ';', '\t'])('finds %j, also after blank rows', (separator) => {
    const text = [
      '',
      ['Email', 'Name'].join(separator),
      ['ana@example.com', '"a,b;c\td"'].join(separator),
    ];
    expect(fields(text.join('\n'))).toEqual([
      [''],
      ['Email', 'Name'],
      ['ana@example.com', 'a,b;c\td'],
    ]);
  });

  it('does not count separators inside a quoted heading', () => {
    expect(fields('"Name, first, last";Email\nAna;ana@example.com')).toEqual([
      ['Name, first, last', 'Email'],
      ['Ana', 'ana@example.com'],
    ]);
  });

  it.each([
    ['Email', 'Name, first'],
    ['Email', 'Name; first'],
    ['Email', 'Surname', 'Notes, tags, other'],
    ['Email', 'Notes; tags; other'],
  ])('reads equal results when a later quoted heading holds a separator: %j, %j', (...headings) => {
    const rows = [headings, headings.map((_, index) => `text ${index}`)];
    for (const separator of [',', ';', '\t']) {
      const line = (row: string[]) => row.map((field) => `"${field}"`).join(separator);
      const onlyWhereNeeded = (row: string[]) =>
        row.map((field) => (/[,;]/.test(field) ? `"${field}"` : field)).join(separator);
      expect(fields(rows.map(line).join('\n'))).toEqual(rows);
      expect(fields(rows.map(onlyWhereNeeded).join('\n'))).toEqual(rows);
    }
  });

  // A text needs quotation marks only when it holds the separator of its own file.
  it.each([
    ['\t', 'Name, first'],
    [';', 'Name, first'],
    ['\t', 'Notes, tags, other'],
    ['\t', 'Notes; tags; other'],
  ])('finds %j when an unquoted heading holds another separator: %j', (separator, heading) => {
    const rows = [
      ['Email', heading],
      ['ana@example.com', 'Ana'],
      ['mia@example.com', 'Mia'],
    ];
    expect(fields(rows.map((row) => row.join(separator)).join('\n'))).toEqual(rows);
  });

  describe.each([
    ['a comma', ','],
    ['a semicolon', ';'],
    ['a tab', '\t'],
  ])('with %s as separator', (_, separator) => {
    /** Quotes a text only where this file needs it, as spreadsheet programs do. */
    const write = (rows: string[][]) =>
      rows
        .map((row) =>
          row
            .map((field) =>
              [separator, '"', '\n'].some((special) => field.includes(special))
                ? `"${field.replaceAll('"', '""')}"`
                : field,
            )
            .join(separator),
        )
        .join('\n');
    const HEADINGS = [
      ['Email', 'Name'],
      ['Email', 'Name, first'],
      ['Email', 'Name; first'],
      ['Email', 'Name\tfirst'],
      ['Notes, tags; other, more; last\tone', 'Email'],
      ['Name, first', 'Email', 'Notes; "tags"; other'],
      ['Name; first', 'Notes, tags,\nother', 'Email', 'Status'],
    ];
    const TEXTS = [
      'Ana',
      '',
      'Lopez, Ana',
      'Lopez; Ana',
      'Lopez\tAna',
      'a, b; c, d; e\tf',
      '"Ana", she said; "hi"',
      'one\ntwo, three; four',
    ];

    it.each(HEADINGS)('reads what was written below %j, %j', (...headings) => {
      const row = (email: string, text: string) =>
        headings.map((heading) => (heading === 'Email' ? email : text));
      for (const text of TEXTS) {
        const rows = [headings, row('ana@example.com', text), row('mia@example.com', text)];
        expect(fields(write(rows))).toEqual(rows);
      }
      const mixed = [headings, ...TEXTS.map((text, index) => row(`c${index}@example.com`, text))];
      expect(fields(write(mixed))).toEqual(mixed);
    });

    it('allows rows with fewer and with more fields than headings', () => {
      const rows = [
        ['Email', 'Name, first', 'Notes; other'],
        ['ana@example.com'],
        ['mia@example.com', 'Stone, Mia'],
        ['zoe@example.com', 'Zoe', 'a; b', 'extra, text'],
      ];
      expect(fields(write(rows))).toEqual(rows);
    });

    it('needs no complete address when the rows have as many fields as the headings', () => {
      const rows = [
        ['Email', 'Name, first; last\tother'],
        ['ana@', 'Ana'],
        ['', 'Mia'],
      ];
      expect(fields(write(rows))).toEqual(rows);
    });

    it('uses the headings when there are no rows', () => {
      const rows = [['Email', 'Name', 'Notes, tags; other']];
      expect(fields(write(rows))).toEqual(rows);
    });
  });

  it('is not misled when texts in the first rows hold more separators than the file has', () => {
    const row = (index: number) => [`c${index}@example.com`, 'a, b, c, d'];
    const rows = [['Email', 'Name'], ...Array.from({ length: 300 }, (_, index) => row(index))];
    expect(fields(rows.map((one) => one.join(';')).join('\n'))).toEqual(rows);
  });

  it('takes the comma when neither the rows nor the headings settle it', () => {
    expect(fields('Contact;Name, first\nana@example.com')).toEqual([
      ['Contact;Name', ' first'],
      ['ana@example.com'],
    ]);
  });

  it('reads a file with one column', () => {
    expect(fields('Email\nana@example.com')).toEqual([['Email'], ['ana@example.com']]);
    expect(fields('Email\nana@example.com\nana@\n\nmia@example.com')).toEqual([
      ['Email'],
      ['ana@example.com'],
      ['ana@'],
      [''],
      ['mia@example.com'],
    ]);
  });
});

it('reads nothing from an empty text or one with only blank rows', () => {
  expect(fields('')).toEqual([]);
  expect(fields('\n \n')).toEqual([[''], [' ']]);
});

// The headings hold only one kind of separator here, so nothing about these files is unclear.
describe.each([',', ';', '\t'])('EC-008 AC-2: plain headings separated by %j', (separator) => {
  const write = (rows: string[][]) =>
    rows
      .map((row) =>
        row
          .map((field) =>
            field.includes(separator) || field.includes('\n') ? `"${field}"` : field,
          )
          .join(separator),
      )
      .join('\n');

  it.each([
    ['commas', ', '],
    ['semicolons', '; '],
  ])('reads rows with two addresses in one field, with %s between them', (_, between) => {
    const rows = [
      ['Name', 'Email'],
      ['Ana', `ana@example.com${between}ana@example.org`],
      ['Mia', `mia@example.com${between}mia@example.org`],
      ['Zoe', 'zoe@example.com'],
    ];
    expect(fields(write(rows))).toEqual(rows);
  });

  it('AC-1: reads a note with addresses on lines of their own', () => {
    const rows = [
      ['Email', 'Note'],
      ['ana@example.com', 'Family:\nmia@example.org\nzoe@example.org\nCall first'],
    ];
    expect(fields(write(rows))).toEqual(rows);
  });
});

describe.each([',', ';', '\t'])('EC-008 AC-2: one column, with %j in the rows', (inRow) => {
  it('keeps it in its field, and still reads quotation marks', () => {
    const text = `Email\nana@example.com${inRow}Ana\n"Mia${inRow} ""Mimi""\nStone"\nzoe@example.com`;
    expect(fields(text)).toEqual([
      ['Email'],
      [`ana@example.com${inRow}Ana`],
      [`Mia${inRow} "Mimi"\nStone`],
      ['zoe@example.com'],
    ]);
  });

  it('does the same when the only heading holds it inside quotation marks', () => {
    expect(fields(`"Email${inRow} work"\nana@example.com${inRow}Ana`)).toEqual([
      [`Email${inRow} work`],
      [`ana@example.com${inRow}Ana`],
    ]);
  });
});

// No text in these files holds the separator of its own file, so none needs quotation marks.
describe.each([
  [',', ';', '\t'],
  [',', '\t', ';'],
  [';', ',', '\t'],
  [';', '\t', ','],
  ['\t', ',', ';'],
  ['\t', ';', ','],
])('EC-008: a file separated by %j that also holds %j', (separator, other, third) => {
  const write = (rows: string[][]) => rows.map((row) => row.join(separator)).join('\n');

  it('AC-2: uses the only separator between the headings, whatever the rows hold', () => {
    const rows = [
      ['Email', 'Name'],
      [`ana@example.com${other}Ana`],
      [`mia@example.com${other}Mia${third}mia@example.org`],
    ];
    expect(fields(write(rows))).toEqual(rows);
  });

  it('AC-2: does not choose a separator that is only inside a quoted heading', () => {
    const text = `"Name${other} first"${separator}Contact\nAna${other}ana@example.com`;
    expect(fields(text)).toEqual([
      [`Name${other} first`, 'Contact'],
      [`Ana${other}ana@example.com`],
    ]);
  });

  it.each([
    ['no rows', []],
    ['only an address', [['ana@example.com']]],
    ['addresses only with the other separator', [['ana@', `a${other}mia@example.org${other}b`]]],
  ])('AC-8: uses the one that gives an address heading, with %s', (_, rows) => {
    for (const headings of [
      ['Email', `Name${other} first`],
      [`Name${other} first`, 'E-mail'],
      ['Email address', `Notes${other}tags${third}more${other}last`],
      // Here a quotation mark after the other separator is an ordinary character.
      [`Size${other}"big"`, 'Email', 'Town'],
    ]) {
      expect(fields(write([headings, ...rows]))).toEqual([headings, ...rows]);
    }
  });

  describe('when the headings do not settle it', () => {
    it.each([
      ['complete addresses', [['ana@example.com', `Lopez${other} Ana`]]],
      ['as many fields as headings', [['ana@', 'Ana']]],
    ])('looks for %s in the rows', (_, rows) => {
      const file = [['Contact', `Name${other} first`], ...rows];
      expect(fields(write(file))).toEqual(file);
    });

    it('takes the most frequent one when the rows say nothing', () => {
      const rows = [['Contact', 'Town', `Name${other} first`]];
      expect(fields(write(rows))).toEqual(rows);
    });

    it('looks at the rows when several give an address heading', () => {
      const rows = [
        [`Email${other}1`, 'Email'],
        ['old', 'ana@example.com'],
      ];
      expect(fields(write(rows))).toEqual(rows);
    });

    it('never takes one that is only in the rows', () => {
      const rows = [
        ['Contact', 'Town', `Name${other} first`],
        [`ana@example.com${third}Ana${third}Rome`],
      ];
      expect(fields(write(rows))).toEqual(rows);
    });
  });
});

it('marks the row in which a quotation mark is never closed', () => {
  expect(readCsv('a,b\n1,"2\n3,4')).toEqual([
    { fields: ['a', 'b'], closed: true },
    { fields: ['1', '2\n3,4'], closed: false },
  ]);
});
