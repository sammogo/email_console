/**
 * Makes one file with everything that the owner needs to get her data back.
 *
 * The file is JSON with the type `BackupFile`. A record has the same path and fields as in the
 * database. JSON has no dates and bytes, so a date is `{ "$date": milliseconds since 1970 }` and
 * bytes are `{ "$bytes": "base64 text" }`. Nothing else in the file is a date.
 *
 * Not in the file:
 * - `allowedUsers`, `senders` and `settings/sender`: a file must never decide who may sign in or send.
 *   The entry of a recipient loses `senderId` for the same reason. A campaign keeps the address of the
 *   person who made and confirmed it, because the history shows it.
 * - `testEmails`: they are temporary.
 * - `worker`: only the cloud job may read it. Without it, sending pauses once for 24 hours.
 * - `groupNames`: they are calculated from the names of the groups.
 * - Recipients and pictures of a draft. Only an attempt to confirm it that stopped can leave some.
 *
 * Other people and the cloud job can change data while the file is made. The records are read in an
 * order that keeps the file usable:
 * - Every customer who is there all the time is in the file, also when her address changes meanwhile.
 *   Very rarely, she is there with both addresses then. After a restore, two customers can have the
 *   same link code, and both are in the file.
 * - When a customer in the file is blocked, deleted or gets another address before the customers are
 *   read completely, that block, erase request or old address is in the file too.
 * - A request to unsubscribe always has its link in the file.
 * - When the file names a customer whose request to erase was saved before the requests are read, the
 *   result says so in `hasOpenErasures`, also when the cloud job already finished that request. She is
 *   known by her link code, so somebody who was added again, with a new code, causes no warning. An
 *   entry without a link code cannot be erased, so its request stays open, which is a warning too.
 * - What is added or changed meanwhile can be there or not. The counts of a campaign that is being
 *   sent can be a little older than its recipients, and a template that is saved at that moment can
 *   have older text than pictures.
 * - A customer without a link code is not in the file. The rules never let the panel save one.
 */
import { toBase64 } from '../../shared/base64.ts';
import type { Clock } from '../../shared/clock.ts';
import { inSteps } from '../../shared/in-steps.ts';

export const FORMAT_VERSION = 1;
/** The free plan allows 50,000 reads a day. The rest is for the panel, the cloud job and counting. */
export const MAX_RECORDS = 40_000;

const RECORDS_PER_PAGE = 500;
/** A draft can hold 1,500 selected customers, and a template a long text. */
const LARGE_RECORDS_PER_PAGE = 50;
/** How many small requests run at the same time. */
const TOGETHER = 10;

export interface SavedRecord {
  /** Such as "campaigns/{id}/recipients/{customer ID}". */
  path: string;
  /** Dates are a Date and bytes a Uint8Array, also inside of other fields. */
  data: Record<string, unknown>;
}

export interface PageQuery {
  /** Such as "customers" or "campaigns/{id}/recipients". */
  collection: string;
  limit: number;
  /** The field that decides the order, before the ID. Without it, only the ID does. */
  orderBy?: string;
  /** The last record of the page before. */
  after?: SavedRecord;
}

export interface BackupStore {
  count(collection: string): Promise<number>;
  readPage(query: PageQuery): Promise<SavedRecord[]>;
  read(path: string): Promise<SavedRecord | undefined>;
}

/** One step of a change. Everything must be read before anything is saved. */
export interface RestoreStep {
  read(path: string): Promise<SavedRecord['data'] | undefined>;
  /** Replaces the whole record. */
  save(path: string, data: SavedRecord['data']): void;
  /** The same, and this field gets the time of the database. */
  saveWithTime(path: string, data: SavedRecord['data'], field: string): void;
  remove(path: string): void;
}

export interface RestoreStore extends BackupStore {
  /**
   * Saves everything of this step, or nothing. `work` can run again when another device saves
   * meanwhile, so it must do nothing else. After an error, the step can still be saved, when only
   * the answer was lost. At most 500 records can be saved in one step.
   */
  change<T>(work: (step: RestoreStep) => Promise<T>): Promise<T>;
}

export interface BackupServices {
  backups: BackupStore;
  clock: Clock;
}

/** What the file holds, in the order of the file. */
export const KINDS = [
  'customers',
  'groups',
  'templates',
  'templatePictures',
  'campaigns',
  'campaignRecipients',
  'campaignPictures',
  'settings',
  'suppressions',
  'unsubscribeLinks',
  'unsubscribes',
  'movedAddresses',
  'erasures',
] as const;
export type BackupKind = (typeof KINDS)[number];

/** The number of records of each kind that are in the file. */
export type BackupCounts = Record<BackupKind, number>;

export interface FileDate {
  $date: number;
}

export interface FileBytes {
  $bytes: string;
}

/** The content of the file. */
export interface BackupFile {
  app: 'email-console';
  formatVersion: number;
  /** When reading started. */
  createdAt: FileDate;
  counts: BackupCounts;
  /** The campaigns whose recipients did not fit. The campaigns themselves are in the file. */
  withoutRecipients: { id: string; name: string; confirmedAt?: FileDate }[];
  records: Record<BackupKind, SavedRecord[]>;
}

/** A finished campaign whose recipients are not in the file. */
export interface LeftOutCampaign {
  id: string;
  name: string;
  /** Missing when the entry is damaged. */
  confirmedAt?: Date;
}

export type BackupResult =
  | {
      status: 'ready';
      fileName: string;
      /** The text of the file in pieces, because one text could be too long for a phone. */
      parts: string[];
      leftOut: LeftOutCampaign[];
      /**
       * The file can name a deleted customer: a request to erase is still open, or it was finished
       * after her name was read.
       */
      hasOpenErasures: boolean;
    }
  /** It does not fit, even without the recipients of all finished campaigns. */
  | { status: 'too-large'; records: number }
  | { status: 'stopped' };

const TOP_COLLECTIONS = [
  'campaigns',
  'templates',
  'customers',
  'groups',
  'unsubscribes',
  'unsubscribeLinks',
  'movedAddresses',
  'suppressions',
  'erasures',
];
const SETTINGS = ['settings/business', 'settings/sending'];

/**
 * Reads everything, or fails. It changes nothing. When `isWanted` returns false, it stops before the
 * next step, so that nothing more is read for a file that nobody waits for.
 */
export async function makeBackup(
  services: BackupServices,
  isWanted: () => boolean,
): Promise<BackupResult> {
  try {
    return await new Making(services, isWanted).run();
  } catch (error) {
    if (error instanceof Stopped) return { status: 'stopped' };
    throw error;
  }
}

class Stopped extends Error {}

interface ReadCampaign {
  path: string;
  status: unknown;
  /** What the owner sees when its recipients are left out. */
  shown: LeftOutCampaign;
}

class Making {
  readonly #store: BackupStore;
  readonly #clock: Clock;
  readonly #isWanted: () => boolean;
  /** The text of each page that was read. */
  readonly #pages: Record<BackupKind, string[]> = forEachKind(() => []);
  readonly #counts: BackupCounts = forEachKind(() => 0);
  /** The link codes of everybody whose name or address is in the file. */
  readonly #named = new Set<unknown>();

  constructor({ backups, clock }: BackupServices, isWanted: () => boolean) {
    this.#store = backups;
    this.#clock = clock;
    this.#isWanted = isWanted;
  }

  async run(): Promise<BackupResult> {
    const createdAt = this.#clock.now();
    let records = SETTINGS.length + sum(await this.#countEach(TOP_COLLECTIONS));
    if (records > MAX_RECORDS) return { status: 'too-large', records };

    // Drafts come before the customers and templates that they name.
    const campaigns: ReadCampaign[] = [];
    await this.#readAll('campaigns', 'campaigns', (record) => campaigns.push(toCampaign(record)));
    const templates: string[] = [];
    await this.#readAll('templates', 'templates', ({ path }) => templates.push(path));

    const confirmed = campaigns.filter(({ status }) => status !== 'draft');
    const templatePictures = templates.map((path) => `${path}/pictures`);
    const campaignPictures = confirmed.map(({ path }) => `${path}/pictures`);
    records += sum(await this.#countEach([...templatePictures, ...campaignPictures]));
    const sizes = await this.#countEach(confirmed.map(recipientsOf));
    records += sum(sizes);

    const leftOut: ReadCampaign[] = [];
    const oldestFirst = confirmed
      .map((campaign, index) => ({ campaign, size: sizes[index]! }))
      .filter(({ campaign, size }) => campaign.status === 'finished' && size > 0)
      .sort((a, b) => timeOf(a.campaign) - timeOf(b.campaign));
    for (const { campaign, size } of oldestFirst) {
      if (records <= MAX_RECORDS) break;
      leftOut.push(campaign);
      records -= size;
    }
    if (records > MAX_RECORDS) return { status: 'too-large', records };

    await this.#each(templatePictures, (path) => this.#readAll('templatePictures', path));
    await this.#each(campaignPictures, (path) => this.#readAll('campaignPictures', path));
    for (const campaign of confirmed) {
      if (leftOut.includes(campaign)) continue;
      await this.#readAll('campaignRecipients', recipientsOf(campaign), this.#remember);
    }
    await this.#readAll('customers', 'customers', this.#remember);
    // After the customers, whose records name their groups.
    await this.#readAll('groups', 'groups');
    for (const path of SETTINGS) {
      const record = await this.#store.read(path);
      this.#add('settings', record ? [record] : []);
    }
    // What protects customers comes last, so that no customer in the file is newer. The links come
    // after the requests that need them.
    await this.#readAll('unsubscribes', 'unsubscribes');
    await this.#readAll('unsubscribeLinks', 'unsubscribeLinks');
    await this.#readAll('movedAddresses', 'movedAddresses');
    await this.#readAll('suppressions', 'suppressions');
    let hasOpenErasures = false;
    await this.#readAll('erasures', 'erasures', ({ path, data }) => {
      hasOpenErasures ||= data['done'] !== true || this.#named.has(idOf(path));
    });
    this.#checkWanted();

    const shown = leftOut.map((campaign) => campaign.shown);
    return {
      status: 'ready',
      fileName: fileNameOf(createdAt),
      parts: this.#toParts(createdAt, shown),
      leftOut: shown,
      hasOpenErasures,
    };
  }

  /** An erased entry keeps its link code, but names nobody. */
  #remember = ({ data: { linkCode, email, firstName, lastName } }: SavedRecord): void => {
    if (email || firstName || lastName) this.#named.add(linkCode);
  };

  #countEach(collections: string[]): Promise<number[]> {
    return this.#each(collections, (path) => this.#store.count(path));
  }

  /** Reads one page after the other, and keeps only its text. */
  async #readAll(
    kind: BackupKind,
    collection: string,
    onRecord: (record: SavedRecord) => void = () => {},
  ): Promise<void> {
    const isLarge = kind === 'campaigns' || kind === 'templates';
    const limit = isLarge ? LARGE_RECORDS_PER_PAGE : RECORDS_PER_PAGE;
    // A customer whose address changes gets another ID, but keeps her link code. In the order of the
    // IDs, she could be on no page or on two.
    const query = { collection, limit, ...(kind === 'customers' && { orderBy: 'linkCode' }) };
    let after: SavedRecord | undefined;
    do {
      this.#checkWanted();
      const page: SavedRecord[] = await this.#store.readPage({ ...query, ...(after && { after }) });
      page.forEach(onRecord);
      this.#add(kind, page);
      after = page.length < limit ? undefined : page.at(-1);
    } while (after);
  }

  #add(kind: BackupKind, records: SavedRecord[]): void {
    if (records.length === 0) return;
    this.#counts[kind] += records.length;
    const texts = records.map(({ path, data: { senderId: _, ...data } }) =>
      JSON.stringify({ path, data: toFileValue(data) }),
    );
    this.#pages[kind].push(texts.join(',\n'));
  }

  async #each<T, R>(all: T[], work: (one: T) => Promise<R>): Promise<R[]> {
    const results: R[] = [];
    for (const step of inSteps(all, TOGETHER)) {
      this.#checkWanted();
      results.push(...(await Promise.all(step.map(work))));
    }
    return results;
  }

  #checkWanted(): void {
    if (!this.#isWanted()) throw new Stopped();
  }

  #toParts(createdAt: Date, withoutRecipients: LeftOutCampaign[]): string[] {
    const head = toFileValue({
      app: 'email-console',
      formatVersion: FORMAT_VERSION,
      createdAt,
      counts: this.#counts,
      withoutRecipients,
    });
    const lists = KINDS.flatMap((kind, index) => [
      `${index > 0 ? ',' : ''}\n"${kind}":[\n`,
      ...this.#pages[kind].map((page, at) => (at > 0 ? `,\n${page}` : page)),
      ']',
    ]);
    // The head without its last bracket, because the records belong to the same object.
    return [`${JSON.stringify(head).slice(0, -1)},"records":{`, ...lists, '}}\n'];
  }
}

const forEachKind = <T>(make: () => T) =>
  Object.fromEntries(KINDS.map((kind) => [kind, make()])) as Record<BackupKind, T>;

const sum = (numbers: number[]): number => numbers.reduce((total, one) => total + one, 0);

export const idOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

const recipientsOf = ({ path }: ReadCampaign): string => `${path}/recipients`;

/** A campaign with a damaged date counts as the oldest. */
const timeOf = ({ shown }: ReadCampaign): number => shown.confirmedAt?.getTime() ?? 0;

function toCampaign({ path, data }: SavedRecord): ReadCampaign {
  const { name, status, confirmedAt } = data;
  const shown = {
    id: idOf(path),
    name: typeof name === 'string' ? name : '',
    ...(confirmedAt instanceof Date && { confirmedAt }),
  };
  return { path, status, shown };
}

function toFileValue(value: unknown): unknown {
  if (value instanceof Date) return { $date: value.getTime() };
  if (value instanceof Uint8Array) return { $bytes: toBase64(value) };
  if (Array.isArray(value)) return value.map(toFileValue);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([name, one]) => [name, toFileValue(one)]));
}

/** With the date on this device, which is "today" for the owner. */
function fileNameOf(date: Date): string {
  const [month, day] = [date.getMonth() + 1, date.getDate()].map((part) =>
    `${part}`.padStart(2, '0'),
  );
  return `email-console-backup-${date.getFullYear()}-${month}-${day}.json`;
}
