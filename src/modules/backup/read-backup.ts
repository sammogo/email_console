/**
 * Opens a backup file. Anybody can change a file, so nothing of it is used before all of it is
 * checked. A file with one wrong record is refused completely, because a part of it could miss a
 * customer who unsubscribed.
 */
import { customerId, type Sha256 } from '../suppression/address.ts';
import {
  FORMAT_VERSION,
  KINDS,
  type BackupFile,
  type BackupKind,
  type SavedRecord,
} from './backup.ts';
import { isObject, isRecordOf } from './record-checks.ts';

export type RecordsByKind = Record<BackupKind, SavedRecord[]>;

/** The checked content of a file, with dates as Date. */
export interface OpenedBackup {
  /** When it was made. */
  createdAt: Date;
  records: RecordsByKind;
}

export type OpenedFile =
  | { status: 'opened'; backup: OpenedBackup }
  /** It is not a backup of this app. */
  | { status: 'other-file' }
  /** A newer version of this app made it. */
  | { status: 'newer-format' }
  | { status: 'damaged' };

/** The last date that Firestore can save. */
const LAST_DATE = Date.UTC(9999, 11, 31);
/** What every backup starts with, also when its end is missing. */
const START = /^\s*\{\s*"app"\s*:\s*"email-console"/;

/** Fails only when the file itself cannot be read from the device. */
export async function openBackup(file: Pick<Blob, 'text'>, sha256: Sha256): Promise<OpenedFile> {
  const text = await file.text();
  let content: unknown;
  try {
    content = JSON.parse(text);
  } catch {
    return { status: START.test(text) ? 'damaged' : 'other-file' };
  }
  if (!isObject(content) || content['app'] !== 'email-console') return { status: 'other-file' };
  const { formatVersion } = content;
  if (Number.isInteger(formatVersion) && Number(formatVersion) > FORMAT_VERSION) {
    return { status: 'newer-format' };
  }
  if (formatVersion !== FORMAT_VERSION) return { status: 'damaged' };
  const backup = readContent(content);
  const isGood =
    backup && fitTogether(backup.records) && (await haveOwnIds(backup.records, sha256));
  return isGood ? { status: 'opened', backup } : { status: 'damaged' };
}

/** Returns nothing when something is missing or wrong. */
function readContent(content: Record<string, unknown>): OpenedBackup | undefined {
  const { counts, records } = content as Partial<BackupFile>;
  const createdAt = fromFileValue(content['createdAt']);
  if (!(createdAt instanceof Date) || !isObject(counts) || !isObject(records)) return undefined;
  const opened: Partial<RecordsByKind> = {};
  for (const kind of KINDS) {
    const list: unknown = records[kind];
    // A file that was cut off or put together by hand has other numbers.
    if (!Array.isArray(list) || counts[kind] !== list.length) return undefined;
    const all = list.map((one) => fromFileValue(one));
    if (!all.every((one) => isRecordOf(kind, one))) return undefined;
    opened[kind] = all;
  }
  return { createdAt, records: opened as RecordsByKind };
}

/**
 * The opposite of toFileValue() in backup.ts, except for bytes, which stay text until they are saved.
 * A wrong date stays as it is, and so does everything that is deeper than any data of the app,
 * because following it could fail.
 */
function fromFileValue(value: unknown, levelsLeft = 10): unknown {
  if (levelsLeft === 0) return value;
  const convert = (one: unknown) => fromFileValue(one, levelsLeft - 1);
  if (Array.isArray(value)) return value.map(convert);
  if (!isObject(value)) return value;
  const { $date } = value;
  const isDate = Number.isInteger($date) && Number($date) >= 0 && Number($date) <= LAST_DATE;
  if (isDate && Object.keys(value).length === 1) return new Date(Number($date));
  return Object.fromEntries(Object.entries(value).map(([name, one]) => [name, convert(one)]));
}

/**
 * Each record is there once. Each recipient and picture belongs to a campaign that is no draft, or
 * to a template.
 */
function fitTogether(records: RecordsByKind): boolean {
  const owners = new Set([...records.campaigns, ...records.templates].map(({ path }) => path));
  const drafts = records.campaigns.filter(({ data }) => data['status'] === 'draft');
  for (const { path } of drafts) owners.delete(path);
  const { campaignRecipients, campaignPictures, templatePictures } = records;
  return (
    KINDS.every((kind) => {
      // A customer who was deleted and added again meanwhile is there with both link codes.
      const keys = records[kind].map(({ path, data }) =>
        kind === 'customers' ? `${path} ${String(data['linkCode'])}` : path,
      );
      return new Set(keys).size === keys.length;
    }) &&
    [...campaignRecipients, ...campaignPictures, ...templatePictures].every(({ path }) =>
      owners.has(path.split('/', 2).join('/')),
    )
  );
}

/** With another ID, a block for the address would not be found. */
async function haveOwnIds(
  { customers, campaignRecipients }: RecordsByKind,
  sha256: Sha256,
): Promise<boolean> {
  const people = [...customers, ...campaignRecipients].filter(({ data }) => data['email'] !== '');
  const matches = await Promise.all(
    people.map(async ({ path, data }) =>
      path.endsWith(`/${await customerId(data['email'] as string, sha256)}`),
    ),
  );
  return matches.every(Boolean);
}
