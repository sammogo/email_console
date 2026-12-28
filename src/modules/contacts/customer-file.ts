/** Reads a file with customers and finds its mistakes. It saves nothing. */
import { isBlank, readCsv } from './csv.ts';
import { cleanCustomer, type TypedCustomer } from './customers.ts';

export const MAX_FILE_ROWS = 10_000;
const MAX_BYTES = 5 * 1024 * 1024;

export interface CustomerFile {
  headings: string[];
  /** Without blank rows. */
  rows: { number: number; fields: string[] }[];
  /** True when some letters could not be read, as in files in an older Windows text format. */
  unreadable: boolean;
}
export type FileRefusal =
  | { status: 'too-large' | 'not-text' | 'empty' | 'only-headings' | 'too-many-rows' }
  | { status: 'open-quote'; row: number };
export type FileResult = { status: 'opened'; file: CustomerFile } | FileRefusal;

/** The start of a PDF, or control characters except tabs and those that end a line or page. */
const NOT_TEXT = /^%PDF-|[\0-\x08\x0e-\x1f]/;

const isUtf16 = ([first, second]: Uint8Array) => first === 0xff && second === 0xfe;

/** Row numbers are those of a spreadsheet program, so the headings are normally row 1. */
export async function readCustomerFile(
  source: Pick<Blob, 'size' | 'arrayBuffer'>,
): Promise<FileResult> {
  if (source.size > MAX_BYTES) return { status: 'too-large' };
  const bytes = new Uint8Array(await source.arrayBuffer());
  // Excel saves "Unicode Text" as UTF-16. The decoder also removes the byte order mark.
  const text = new TextDecoder(isUtf16(bytes) ? 'utf-16le' : 'utf-8').decode(bytes);
  if (NOT_TEXT.test(text)) return { status: 'not-text' };

  const [headings, ...rows] = readCsv(text)
    .map((record, index) => ({ ...record, number: index + 1 }))
    .filter((record) => !isBlank(record));
  if (!headings) return { status: 'empty' };
  const open = [headings, ...rows].find(({ closed }) => !closed);
  if (open) return { status: 'open-quote', row: open.number };
  if (rows.length === 0) return { status: 'only-headings' };
  if (rows.length > MAX_FILE_ROWS) return { status: 'too-many-rows' };
  return {
    status: 'opened',
    file: {
      headings: headings.fields.map((heading) => heading.trim()),
      rows: rows.map(({ number, fields }) => ({ number, fields })),
      unreadable: text.includes('\uFFFD'),
    },
  };
}

export type ColumnName = keyof TypedCustomer | 'status';
/** The position of each column in the file, or undefined when the file does not have it. */
export type Columns = Record<ColumnName, number | undefined>;

/** In lower-case letters, without spaces, digits and punctuation. */
const KNOWN_HEADINGS: Record<ColumnName, string[]> = {
  email: ['email', 'emailaddress', 'mail'],
  firstName: ['firstname', 'givenname', 'forename'],
  lastName: ['lastname', 'surname', 'familyname'],
  status: [
    'status',
    'emailstatus',
    'emailsubscriptionstatus',
    'subscriptionstatus',
    'subscriberstatus',
  ],
};

/** Recognizes the columns by their headings. When several fit, it takes the first. */
export function chooseColumns(headings: string[]): Columns {
  const simple = headings.map((heading) => heading.toLowerCase().replace(/[^\p{L}]/gu, ''));
  const find = (name: ColumnName) => {
    const index = simple.findIndex((heading) => KNOWN_HEADINGS[name].includes(heading));
    return index === -1 ? undefined : index;
  };
  return {
    email: find('email'),
    firstName: find('firstName'),
    lastName: find('lastName'),
    status: find('status'),
  };
}

export interface ReadyRow extends TypedCustomer {
  number: number;
  /** The exact text in the status column. */
  status: string;
}
export interface ProblemRow {
  number: number;
  reason: 'too-many-fields' | 'no-address' | 'invalid-address' | 'name-too-long';
  /** The exact text in the address column. */
  email: string;
}

/** Sorts the rows into those that can become customers and those with a mistake. */
export function checkRows(
  { headings, rows }: CustomerFile,
  columns: Columns,
): { ready: ReadyRow[]; problems: ProblemRow[] } {
  const ready: ReadyRow[] = [];
  const problems: ProblemRow[] = [];
  for (const { number, fields } of rows) {
    // Some programs leave out empty fields at the end of a row.
    const field = (name: ColumnName) => fields[columns[name] ?? -1] ?? '';
    const email = field('email');
    const cleaned = cleanCustomer({
      email,
      firstName: field('firstName'),
      lastName: field('lastName'),
    });
    if (fields.slice(headings.length).some((extra) => extra.trim())) {
      // An extra comma moves the later texts to a wrong column, so nothing in this row is certain.
      problems.push({ number, reason: 'too-many-fields', email });
    } else if (!email.trim()) {
      problems.push({ number, reason: 'no-address', email });
    } else if ('status' in cleaned) {
      problems.push({ number, reason: cleaned.status, email });
    } else {
      ready.push({ number, ...cleaned, status: field('status') });
    }
  }
  return { ready, problems };
}
