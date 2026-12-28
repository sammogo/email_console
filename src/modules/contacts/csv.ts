/** Reads the text of a CSV file. */
import { cleanAddress, isValidAddress } from '../suppression/address.ts';
import { chooseColumns } from './columns.ts';

export interface CsvRecord {
  /** The exact texts, without the quotation marks around them. */
  fields: string[];
  /** False when a quotation mark was opened and never closed, so that it swallowed all later rows. */
  closed: boolean;
}

const SEPARATORS = [',', ';', '\t'];
/** Enough rows to recognize the separator, also in a large file. */
const SAMPLE_ROWS = 100;

/** Also true for a row of only separators, whichever one the file turns out to use. */
export const isBlank = ({ fields }: CsvRecord): boolean =>
  fields.every((field) => /^[\s,;]*$/.test(field));

interface FoundRecord extends CsvRecord {
  /** The separators between the fields. */
  found: string[];
}

function* readRecords(text: string, separators: string[]): Generator<FoundRecord> {
  const fieldEnd = new RegExp(`[${separators.join('')}\r\n]`, 'g');
  let at = 0;
  while (at < text.length) {
    const record: FoundRecord = { fields: [], closed: true, found: [] };
    let more = true;
    while (more) {
      let field = '';
      let quoted = text[at] === '"';
      if (quoted) at += 1;
      while (quoted) {
        const quote = text.indexOf('"', at);
        record.closed = quote !== -1;
        const end = record.closed ? quote : text.length;
        field += text.slice(at, end);
        // Two quotation marks inside a quoted text stand for one.
        quoted = text[end + 1] === '"';
        if (quoted) field += '"';
        at = end + (quoted ? 2 : 1);
      }
      fieldEnd.lastIndex = at;
      const end = fieldEnd.exec(text)?.index ?? text.length;
      record.fields.push(field + text.slice(at, end));
      const separator = separators.find((candidate) => candidate === text[end]);
      if (separator) record.found.push(separator);
      more = separator !== undefined;
      at = more ? end + 1 : end;
    }
    if (text[at] === '\r') at += 1;
    if (text[at] === '\n') at += 1;
    yield record;
  }
}

/** Reads the first rows that are not blank. */
function firstRows(text: string, separators: string[], limit: number): FoundRecord[] {
  const rows: FoundRecord[] = [];
  for (const record of readRecords(text, separators)) {
    if (!isBlank(record)) rows.push(record);
    if (rows.length === limit) break;
  }
  return rows;
}

const isAddress = (field: string) => isValidAddress(cleanAddress(field));

/** Reads the headings as in a file with this separator, where the others are ordinary characters. */
const givesAddressHeading = (text: string, separator: string) =>
  firstRows(text, [separator], 1).some(({ fields }) => chooseColumns(fields).email !== undefined);

/**
 * Finds the separator that ends the fields, or none when the file has one column. Only separators
 * between the headings can be chosen, and the rows count only when the headings do not settle it.
 */
function findSeparator(text: string): string[] {
  // Every separator ends a field here, so that a quotation mark after any of them opens a quoted
  // text. Separators inside quoted headings are then never found.
  const betweenHeadings = firstRows(text, SEPARATORS, 1).flatMap(({ found }) => found);
  const kinds = SEPARATORS.filter((separator) => betweenHeadings.includes(separator));
  if (kinds.length < 2) return kinds;
  const withAddress = kinds.filter((separator) => givesAddressHeading(text, separator));
  return withAddress.length === 1 ? withAddress : [guessFromRows(text, kinds, betweenHeadings)];
}

/**
 * Takes the separator with the best evidence. Later evidence counts only when the earlier is equal:
 * 1. Rows with a complete address in a field. A wrong separator leaves other texts attached to it.
 * 2. Rows with as many fields as there are headings.
 * 3. How often it stands between the headings. After that, the order of SEPARATORS decides.
 */
function guessFromRows(text: string, kinds: string[], betweenHeadings: string[]): string {
  const evidence = kinds.map((separator) => {
    const [headings, ...rows] = firstRows(text, [separator], SAMPLE_ROWS + 1);
    return {
      separator,
      counts: [
        rows.filter(({ fields }) => fields.some(isAddress)).length,
        rows.filter(({ fields }) => fields.length === headings?.fields.length).length,
        betweenHeadings.filter((one) => one === separator).length,
      ],
    };
  });
  return evidence.reduce((best, next) => {
    const differences = next.counts.map((count, index) => count - best.counts[index]!);
    return (differences.find((difference) => difference !== 0) ?? 0) > 0 ? next : best;
  }).separator;
}

/** Finds out itself whether commas, semicolons or tabs separate the fields. */
export function readCsv(text: string): CsvRecord[] {
  const records = readRecords(text, findSeparator(text));
  return Array.from(records, ({ fields, closed }) => ({ fields, closed }));
}
