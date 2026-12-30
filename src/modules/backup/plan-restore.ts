/** Compares a backup with the current data, and plans what a restore must save. It changes nothing. */
import type { Clock } from '../../shared/clock.ts';
import { inSteps } from '../../shared/in-steps.ts';
import { isSame } from '../../shared/is-same.ts';
import {
  eraseIfDeleted,
  restoreCampaign,
  restoreRecipient,
} from '../campaigns/restore-campaign.ts';
import { customersToRestore, newestFirst, restoreCustomer } from '../contacts/restore-customers.ts';
import type { Group } from '../groups/groups.ts';
import {
  countGroupWrites,
  groupsToRestore,
  type RestoredGroups,
} from '../groups/restore-groups.ts';
import { isDailyLimit, limitAfterRestore } from '../sending/daily-limit.ts';
import { ERASURES } from '../sending/erased.ts';
import type { Sha256 } from '../suppression/address.ts';
import { readEntry } from '../suppression/do-not-send.ts';
import {
  blocksToRestore,
  linksToRestore,
  withLinks,
  type Protection,
  type RestoredBlocks,
} from '../suppression/restore-blocks.ts';
import type { BackupStore, RestoreStore, SavedRecord } from './backup.ts';
import type { OpenedBackup, RecordsByKind } from './read-backup.ts';
import { picturesToRestore, type RestoredPictures } from './restore-pictures.ts';

export interface RestoreServices {
  backups: RestoreStore;
  clock: Clock;
  sha256: Sha256;
}

const RECORDS_PER_PAGE = 500;
/** How many small requests run at the same time. */
const TOGETHER = 10;
export const LIMIT_PATH = 'settings/sending';

type Fields = SavedRecord['data'];

/** A record that must be saved. `isNew` is false when it replaces one that is there. */
export interface PlannedRecord extends SavedRecord {
  isNew: boolean;
}

export interface PlannedCampaign {
  campaign: SavedRecord;
  /** Without those that an earlier restore saved before it stopped. */
  recipients: PlannedRecord[];
  /** Everybody whose name comes back, also when an earlier restore saved her. */
  named: SavedRecord[];
  /** Also without those that are already saved. */
  pictures: PlannedRecord[];
}

/** A template and its pictures belong together, so one step saves both. */
export interface PlannedTemplate extends PlannedRecord {
  /** False when only its pictures are not as in the backup. */
  hasNewText: boolean;
  pictures: RestoredPictures;
  /** All its pictures in the backup. */
  allPictures: SavedRecord[];
}

/** A request to erase a deleted customer that only the backup has. */
export interface PlannedErasure {
  linkCode: string;
  customerId: string;
}

/** Everything that decides who is blocked. */
export type ProtectionRecords = Pick<
  RecordsByKind,
  'customers' | 'unsubscribeLinks' | 'unsubscribes' | 'movedAddresses' | 'suppressions'
>;

export interface CurrentRecords extends ProtectionRecords {
  groups: SavedRecord[];
  /** The records with the same path as a template, campaign or setting in the backup. */
  others: Map<string, Fields>;
  /** What an earlier restore saved of campaigns that do not exist yet, by path. */
  recipients: Map<string, Fields>;
  /**
   * What the pictures need, by the path of their template or campaign. The pictures themselves are
   * not kept, because they are large.
   */
  pictures: Map<string, RestoredPictures>;
  erasures: SavedRecord[];
}

export interface RestorePlan {
  backup: OpenedBackup;
  now: CurrentRecords;
  /** The link codes of everybody who was deleted on purpose, here or in the backup. */
  deleted: ReadonlySet<string>;
  erasures: PlannedErasure[];
  /** Who the backup and the database know, for looking at the blocks again. */
  protection: { backup: Protection; current: Protection };
  /** The missing addresses of each link code. */
  links: Map<string, string[]>;
  moved: PlannedRecord[];
  blocks: RestoredBlocks['entries'];
  settings: PlannedRecord[];
  groups: RestoredGroups;
  customers: PlannedRecord[];
  templates: PlannedTemplate[];
  campaigns: PlannedCampaign[];
}

export const idOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);
const parentOf = (path: string): string => path.slice(0, path.lastIndexOf('/'));
/** The path of the campaign or template that a recipient or picture belongs to. */
export const ownerOf = (path: string): string => parentOf(parentOf(path));

/** The time of a damaged request. Nothing can be later than now, so it counts as now. */
const UNKNOWN = new Date(8.64e15);

export function toProtection(records: ProtectionRecords): Protection {
  const customers = new Map<string, string[]>();
  for (const { path, data } of newestFirst(records.customers)) {
    const id = idOf(path);
    customers.set(id, [...(customers.get(id) ?? []), data['linkCode'] as string]);
  }
  const byId = <T>(list: SavedRecord[], read: (data: Fields) => T) =>
    new Map(list.map(({ path, data }) => [idOf(path), read(data)]));
  return {
    customers,
    links: byId(records.unsubscribeLinks, ({ customerIds }) => customerIds as string[]),
    moved: byId(records.movedAddresses, ({ linkCode }) => linkCode as string),
    requests: byId(records.unsubscribes, ({ at, applied }) => ({
      at: at instanceof Date ? at : UNKNOWN,
      applied: applied === true,
    })),
    entries: byId(records.suppressions, readEntry),
  };
}

/** Ends a task that nobody waits for any more. */
export class Stopped extends Error {}

export function checkWanted(isWanted: () => boolean): void {
  if (!isWanted()) throw new Stopped();
}

/** Reads a whole collection, page by page. */
export async function readAll(
  store: BackupStore,
  collection: string,
  isWanted: () => boolean,
  orderBy?: string,
): Promise<SavedRecord[]> {
  const all: SavedRecord[] = [];
  let after: SavedRecord | undefined;
  do {
    checkWanted(isWanted);
    const page: SavedRecord[] = await store.readPage({
      ...{ collection, limit: RECORDS_PER_PAGE },
      ...(orderBy && { orderBy }),
      ...(after && { after }),
    });
    all.push(...page);
    after = page.length < RECORDS_PER_PAGE ? undefined : page.at(-1);
  } while (after);
  return all;
}

async function readCurrent(
  store: BackupStore,
  { records }: OpenedBackup,
  isWanted: () => boolean,
): Promise<CurrentRecords> {
  const all = (collection: string, orderBy?: string) =>
    readAll(store, collection, isWanted, orderBy);
  // The link code stays when an address changes meanwhile, so nobody is missed.
  const customers = await all('customers', 'linkCode');
  const groups = await all('groups');

  const others = new Map<string, Fields>();
  const wanted = [...records.templates, ...records.campaigns, ...records.settings];
  for (const step of inSteps(wanted, TOGETHER)) {
    checkWanted(isWanted);
    const found = await Promise.all(step.map(({ path }) => store.read(path)));
    for (const record of found) if (record) others.set(record.path, record.data);
  }

  const recipients = new Map<string, Fields>();
  for (const list of new Set(records.campaignRecipients.map(({ path }) => parentOf(path)))) {
    if (others.has(parentOf(list))) continue;
    for (const { path, data } of await all(list)) recipients.set(path, data);
  }

  const pictures = new Map<string, RestoredPictures>();
  const saved = picturesByOwner(records);
  // The pictures of a campaign that exists do not change, and those of a missing template are gone.
  const owners = [
    ...records.templates.filter(({ path }) => others.has(path)),
    ...records.campaigns.filter(({ path }) => !others.has(path) && saved.has(path)),
  ];
  for (const step of inSteps(owners, TOGETHER)) {
    await Promise.all(
      step.map(async ({ path }) => {
        const found = await all(`${path}/pictures`);
        pictures.set(path, picturesToRestore(saved.get(path) ?? [], found));
      }),
    );
  }

  // What protects customers comes last, as in a backup.
  const unsubscribeLinks = await all('unsubscribeLinks');
  const movedAddresses = await all('movedAddresses');
  const unsubscribes = await all('unsubscribes');
  const suppressions = await all('suppressions');
  const erasures = await all(ERASURES);
  return {
    ...{ customers, groups, others, recipients, pictures },
    ...{ unsubscribeLinks, movedAddresses, unsubscribes, suppressions, erasures },
  };
}

const picturesByOwner = ({ templatePictures, campaignPictures }: RecordsByKind) =>
  Map.groupBy([...templatePictures, ...campaignPictures], ({ path }) => ownerOf(path));

/** Reads everything that it needs, or fails. Returns nothing when nobody waits for it any more. */
export async function planRestore(
  { backups, clock }: Pick<RestoreServices, 'backups' | 'clock'>,
  backup: OpenedBackup,
  isWanted: () => boolean,
): Promise<RestorePlan | undefined> {
  try {
    return compare(backup, await readCurrent(backups, backup, isWanted), clock.now());
  } catch (error) {
    if (error instanceof Stopped) return undefined;
    throw error;
  }
}

function compare(backup: OpenedBackup, now: CurrentRecords, time: Date): RestorePlan {
  const { records } = backup;
  const saved = toProtection(records);
  const before = toProtection(now);
  const links = linksToRestore(saved, before);
  const current = { ...before, links: withLinks(before.links, links) };
  const deleted = new Set([...now.erasures, ...records.erasures].map(({ path }) => idOf(path)));
  return {
    ...{ backup, now, links, deleted },
    erasures: planErasures(records, now, current),
    protection: { backup: saved, current },
    moved: records.movedAddresses
      .filter(({ path }) => !before.moved.has(idOf(path)))
      .map((record) => ({ ...record, isNew: true })),
    blocks: blocksToRestore(saved, current, time).entries,
    settings: changed(records.settings, now.others, (data, found) =>
      restoreSetting(data, found, now.customers.length === 0),
    ),
    groups: groupsToRestore(records.groups.map(toGroup), now.groups.map(toGroup)),
    customers: planCustomers(records, now.customers, deleted),
    templates: planTemplates(records, now),
    campaigns: planCampaigns(records, now, deleted),
  };
}

/**
 * The requests in the backup that are missing here. Without them, an older backup would bring the
 * customers back, and their names would stay in the campaigns that are here. Not for somebody who is
 * a customer now, because the cloud job would take her out of campaigns that wait for her. The rules
 * accept only an address that belongs to the link code, which is always so after the panel deleted
 * her.
 */
function planErasures(
  { erasures }: RecordsByKind,
  now: CurrentRecords,
  { links }: Protection,
): PlannedErasure[] {
  const known = new Set<unknown>([
    ...now.erasures.map(({ path }) => idOf(path)),
    ...now.customers.map(({ data }) => data['linkCode']),
  ]);
  return erasures
    .map(({ path, data }) => ({
      linkCode: idOf(path),
      customerId: data['customerId'] as string,
    }))
    .filter(
      ({ linkCode, customerId }) =>
        !known.has(linkCode) && links.get(linkCode)?.includes(customerId),
    );
}

/** Every customer as she is after the restore: those who are here now, and those who come back. */
export const customersAfter = ({ now, customers }: RestorePlan): SavedRecord[] => {
  const after = new Map(now.customers.map((one) => [one.path, one]));
  for (const { path, data } of customers) after.set(path, { path, data });
  return [...after.values()];
};

/** How many records are saved or removed for a template. */
export const countTemplateWrites = ({ hasNewText, pictures }: PlannedTemplate): number =>
  Number(hasNewText) + pictures.changes.length + pictures.removed.length;

/** What the change of each group saves, in the order of the plan. */
export function groupWrites({ now, groups }: RestorePlan): number[] {
  const names = new Map(now.groups.map(toGroup).map(({ id, name }) => [id, name]));
  return groups.changes.map(({ id, name }) => countGroupWrites(name, names.get(id)));
}

const toGroup = ({ path, data }: SavedRecord): Group => ({
  id: idOf(path),
  name: data['name'] as string,
});

/** The records that are not yet as `restore` wants them. */
function changed(
  records: SavedRecord[],
  current: ReadonlyMap<string, Fields>,
  restore: (data: Fields, found: Fields | undefined) => Fields,
): PlannedRecord[] {
  return records.flatMap(({ path, data }) => {
    const found = current.get(path);
    const after = restore(data, found);
    return isSame(after, found) ? [] : [{ path, data: after, isNew: !found }];
  });
}

/** Only a new time is no change of a template. */
export const restoreTemplate = (saved: Fields, current: Fields | undefined): Fields =>
  current && isSame({ ...current, updatedAt: undefined }, { ...saved, updatedAt: undefined })
    ? current
    : saved;

/**
 * A restore never raises the daily limit, because emails were perhaps already sent today. Only when
 * all data was lost, the limit in the backup is the one that she had.
 */
export function restoreSetting(
  saved: Fields,
  current: Fields | undefined,
  isEverythingLost: boolean,
): Fields {
  const { dailyLimit } = saved;
  if (!isDailyLimit(dailyLimit) || (isEverythingLost && !current)) return saved;
  return { dailyLimit: limitAfterRestore(dailyLimit, current?.['dailyLimit']) };
}

export const groupsIn = ({ groups }: RecordsByKind): Set<string> =>
  new Set(groups.map(({ path }) => idOf(path)));

function planCustomers(
  records: RecordsByKind,
  now: SavedRecord[],
  deleted: ReadonlySet<string>,
): PlannedRecord[] {
  const current = new Map(now.map(({ path, data }) => [path, data]));
  const groups = groupsIn(records);
  return changed(customersToRestore(records.customers, deleted), current, (data, found) =>
    restoreCustomer(data, found, groups),
  );
}

function planTemplates(records: RecordsByKind, now: CurrentRecords): PlannedTemplate[] {
  const saved = picturesByOwner(records);
  return records.templates.flatMap(({ path, data }) => {
    const found = now.others.get(path);
    const after = restoreTemplate(data, found);
    const hasNewText = !isSame(after, found);
    const allPictures = saved.get(path) ?? [];
    const pictures = now.pictures.get(path) ?? picturesToRestore(allPictures, []);
    const planned = { path, data: after, isNew: !found, hasNewText, pictures, allPictures };
    return countTemplateWrites(planned) > 0 ? [planned] : [];
  });
}

/** A campaign that still exists stays as it is, with its recipients and pictures. */
function planCampaigns(
  records: RecordsByKind,
  now: CurrentRecords,
  deleted: ReadonlySet<string>,
): PlannedCampaign[] {
  const lists = Map.groupBy(records.campaignRecipients, ({ path }) => ownerOf(path));
  return records.campaigns
    .filter(({ path }) => !now.others.has(path))
    .map(({ path, data }) => {
      const recipients = (lists.get(path) ?? []).map((one) => ({
        path: one.path,
        data: eraseIfDeleted(restoreRecipient(one.data, data['status']), deleted),
      }));
      const restored = restoreCampaign(
        data,
        recipients.map((one) => one.data),
      );
      return {
        campaign: { path, data: restored },
        recipients: changed(recipients, now.recipients, (one) => one),
        named: recipients.filter((one) => one.data['isErased'] !== true),
        pictures: now.pictures.get(path)?.changes ?? [],
      };
    });
}
