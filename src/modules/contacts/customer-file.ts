/** Reads a file with customers and finds its mistakes. It saves nothing. */
import { cleanAddress, isValidAddress } from '../suppression/address.ts';
import type { ColumnName, Columns } from './columns.ts';
import { isBlank, readCsv } from './csv.ts';
import { cleanCustomer, type TypedCustomer } from './customers.ts';

export { chooseColumns, type ColumnName, type Columns } from './columns.ts';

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

/** True when the first row holds an address, so that a customer was read as the headings. */
export const hasNoHeadings = ({ headings }: CustomerFile): boolean =>
  headings.some((heading) => isValidAddress(cleanAddress(heading)));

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
  /**
   * The exact text in the status column. With too many fields, the real address and status can be
   * in other columns, so look at all fields of this row in the file then.
   */
  status: string;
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
    const status = field('status');
    const cleaned = cleanCustomer({
      email,
      firstName: field('firstName'),
      lastName: field('lastName'),
    });
    if (fields.slice(headings.length).some((extra) => extra.trim())) {
      // An extra comma moves the later texts to a wrong column, so nothing in this row is certain.
      problems.push({ number, reason: 'too-many-fields', email, status });
    } else if (!email.trim()) {
      problems.push({ number, reason: 'no-address', email, status });
    } else if ('status' in cleaned) {
      problems.push({ number, reason: cleaned.status, email, status });
    } else {
      ready.push({ number, ...cleaned, status });
    }
  }
  return { ready, problems };
}
