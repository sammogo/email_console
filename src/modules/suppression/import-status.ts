/** Decides which addresses a customer file blocks. The status text never makes anyone reachable. */
import { cleanAddress, isValidAddress } from './address.ts';
import { withUnsubscribe, type Entry, type Suppression } from './do-not-send.ts';

interface StatusRow {
  number: number;
  email: string;
  /** The exact text in the status column. */
  status: string;
}
interface CheckedRows {
  ready: StatusRow[];
  problems: (StatusRow & { reason: string })[];
}
interface FileRow {
  number: number;
  fields: string[];
}

/** Ignores capitals, spaces and punctuation, such as quotation marks that belong to the text. */
const saysUnsubscribed = (status: string) =>
  status.toLowerCase().replace(/[^\p{L}]/gu, '') === 'unsubscribed';

/** An extra comma moved the texts of these rows, so the address and status can be in any field. */
const shiftedRows = ({ problems }: Pick<CheckedRows, 'problems'>) =>
  new Set(problems.filter(({ reason }) => reason === 'too-many-fields').map((row) => row.number));

/**
 * Finds every complete address with "Unsubscribed" in at least one of its rows. A row with a
 * problem counts too, although it does not become a customer. `rows` are all rows of the file.
 */
export function unsubscribedAddresses(checked: CheckedRows, rows: FileRow[]): Set<string> {
  const shifted = shiftedRows(checked);
  const candidates = [
    ...[...checked.ready, ...checked.problems].map(({ email, status }) => ({
      emails: [email],
      texts: [status],
    })),
    ...rows
      .filter(({ number }) => shifted.has(number))
      .map(({ fields }) => ({ emails: fields, texts: fields })),
  ];
  return new Set(
    candidates
      .filter(({ texts }) => texts.some(saysUnsubscribed))
      .flatMap(({ emails }) => emails.map(cleanAddress))
      .filter(isValidAddress),
  );
}

/**
 * Counts the rows that say "Unsubscribed" only outside the chosen status column, and gives the
 * positions of those columns. Such a text can be the status of a phone number, so it does not block
 * an address by itself. Rows with too many fields are left out, because all their fields count.
 */
export function unsubscribedElsewhere(
  checked: Pick<CheckedRows, 'problems'>,
  rows: FileRow[],
  statusColumn: number | undefined,
): { rows: number; columns: number[] } {
  const shifted = shiftedRows(checked);
  const found = rows
    .filter(({ number }) => !shifted.has(number))
    .map(({ fields }) => [...fields.keys()].filter((index) => saysUnsubscribed(fields[index]!)))
    .filter((columns) => columns.length > 0 && !columns.some((index) => index === statusColumn));
  return { rows: found.length, columns: [...new Set(found.flat())].sort((a, b) => a - b) };
}

/** Unsubscribes these addresses by a file, and returns only the entries that must be saved. */
export function unsubscribeAll(
  entries: { id: string; entry: Entry }[],
  at: Date,
): { id: string; entry: Suppression }[] {
  return entries.flatMap(({ id, entry }) => {
    const after = withUnsubscribe(entry, at, 'import');
    return after && after !== 'damaged' && after !== entry ? [{ id, entry: after }] : [];
  });
}
