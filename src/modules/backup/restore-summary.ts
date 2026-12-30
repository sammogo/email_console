/** What the owner sees before she confirms a restore. */
import { campaignName } from '../campaigns/drafts.ts';
import type { CampaignCounts } from '../campaigns/counts.ts';
import { countLeftOut, customersToRestore } from '../contacts/restore-customers.ts';
import type { SavedRecord } from './backup.ts';
import {
  countTemplateWrites,
  customersAfter,
  groupWrites,
  idOf,
  LIMIT_PATH,
  ownerOf,
  type CurrentRecords,
  type PlannedRecord,
  type RestorePlan,
} from './plan-restore.ts';
import type { RecordsByKind } from './read-backup.ts';

/** The free plan of Firestore allows this many. */
export const WRITES_PER_DAY = 20_000;

export interface Tally {
  add: number;
  change: number;
  /** They stay as they are. */
  same: number;
}

export type SummaryKind =
  | 'customers'
  | 'groups'
  /** Also changes when only its pictures do. */
  | 'templates'
  /** Those of templates and campaigns. */
  | 'pictures'
  | 'settings'
  | 'blocks'
  | 'campaigns'
  | 'recipients'
  | 'links'
  | 'moved'
  | 'erasures';

export interface RestoreSummary {
  madeAt: Date;
  tallies: Record<SummaryKind, Tally>;
  /** How many records must be saved. */
  writes: number;
  /**
   * "empty" means that there are no customers and no blocks here. With "nothing-newer", the backup
   * knows everybody who is here, as after a restore that stopped. In both cases her data was perhaps
   * lost, and with it everybody who unsubscribed after the backup.
   */
  current: 'empty' | 'nothing-newer' | 'newer';
  /** Data was perhaps lost, and the cloud job waits when it finds campaigns that it does not know. */
  canPause: boolean;
  /** How many customers of the backup do not come back, because they were deleted on purpose. */
  leftOut: number;
  /** How many customers are there with their old and their new address afterwards. */
  twice: number;
  /** They come back with another name, because another group uses theirs. */
  renamedGroups: { name: string; newName: string }[];
  /** Current groups that keep their name, because another group uses the one in the backup. */
  keptGroups: string[];
  /** The limit after the restore, when that in the backup is higher. */
  keptLimit?: number;
  /** The names of the campaigns that come back. */
  drafts: string[];
  cancelled: string[];
  finished: string[];
  /** Those of them whose recipients are not in the backup. */
  withoutRecipients: string[];
  /** Those of them that had more pictures than the backup has. */
  withoutPictures: string[];
}

export function summarize(plan: RestorePlan): RestoreSummary {
  const { backup, now, links, moved, blocks, settings, groups } = plan;
  const { customers, templates, campaigns, deleted, erasures } = plan;
  const { records } = backup;
  const recipients = campaigns.flatMap((one) => one.recipients);
  const pictures = [
    ...templates.flatMap((one) => one.pictures.changes),
    ...campaigns.flatMap((one) => one.pictures),
  ];
  const known = new Set(now.unsubscribeLinks.map(({ path }) => idOf(path)));
  const blocked = new Set(now.suppressions.map(({ path }) => idOf(path)));

  const names = new Map(records.groups.map(({ path, data }) => [idOf(path), data['name']]));
  const limit = [...settings, ...toRecords(now)].find(({ path }) => path === LIMIT_PATH);
  const inBackup = records.settings.find(({ path }) => path === LIMIT_PATH);
  const keptLimit = limit?.data['dailyLimit'] as number;

  const current = compareAge(records, now);
  const returning = campaigns.map(({ campaign }) => campaign);
  const withStatus = (status: string) =>
    returning.filter(({ data }) => data['status'] === status).map(toName);
  const withRecipients = new Set(records.campaignRecipients.map(({ path }) => ownerOf(path)));
  const pictureOwners = records.campaignPictures.map(({ path }) => ownerOf(path));
  const countPictures = (path: string) => pictureOwners.filter((one) => one === path).length;
  return {
    madeAt: backup.createdAt,
    tallies: {
      customers: tally(customers, customersToRestore(records.customers, deleted).length),
      groups: tally(groups.changes, records.groups.length),
      templates: tally(templates, records.templates.length),
      pictures: tally(pictures, records.templatePictures.length + pictureOwners.length),
      settings: tally(settings, records.settings.length),
      blocks: {
        ...tally(markNew(blocks.keys(), blocked), 0),
        same: records.suppressions.filter(({ path }) => !blocks.has(idOf(path))).length,
      },
      campaigns: tally(
        returning.map(() => ({ isNew: true })),
        records.campaigns.length,
      ),
      recipients: tally(recipients, records.campaignRecipients.length),
      links: {
        ...tally(markNew(links.keys(), known), 0),
        same: records.unsubscribeLinks.filter(({ path }) => !links.has(idOf(path))).length,
      },
      moved: tally(moved, records.movedAddresses.length),
      erasures: tally(
        erasures.map(() => ({ isNew: true })),
        records.erasures.length,
      ),
    },
    writes: countWrites(plan, known),
    current,
    // Also when an earlier restore has already brought them back.
    canPause:
      current !== 'newer' && records.campaigns.some(({ data }) => data['status'] !== 'draft'),
    leftOut: countLeftOut(records.customers, deleted, customersAfter(plan)),
    twice: countTwice(plan),
    renamedGroups: groups.changes
      .map(({ id, name }) => ({ name: names.get(id) as string, newName: name }))
      .filter(({ name, newName }) => name !== newName),
    keptGroups: groups.kept.map(({ name }) => name),
    ...(inBackup && inBackup.data['dailyLimit'] !== keptLimit && { keptLimit }),
    drafts: withStatus('draft'),
    cancelled: withStatus('cancelled'),
    finished: withStatus('finished'),
    withoutRecipients: returning
      .filter(({ path, data }) => {
        const counts = data['counts'] as CampaignCounts | undefined;
        return counts && counts.total > 0 && !withRecipients.has(path);
      })
      .map(toName),
    // A campaign says how many it had, and a template does not.
    withoutPictures: returning
      .filter(({ path, data }) => Number(data['pictureCount']) > countPictures(path))
      .map(toName),
  };
}

const toId = ({ path }: SavedRecord): string => idOf(path);

const toName = ({ data }: SavedRecord): string => campaignName({ name: data['name'] as string });

const toRecords = ({ others }: CurrentRecords): SavedRecord[] =>
  [...others].map(([path, data]) => ({ path, data }));

const markNew = <T>(ids: Iterable<T>, known: ReadonlySet<T>): { isNew: boolean }[] =>
  [...ids].map((id) => ({ isNew: !known.has(id) }));

/** `total` is the number of records in the backup. */
function tally(planned: Pick<PlannedRecord, 'isNew'>[], total: number): Tally {
  const add = planned.filter(({ isNew }) => isNew).length;
  return { add, change: planned.length - add, same: total - planned.length };
}

function countWrites(plan: RestorePlan, knownLinks: ReadonlySet<string>): number {
  const { links, moved, blocks, erasures, settings, customers, templates, campaigns } = plan;
  // The rules allow only one more address in each change of a link.
  const perLink = [...links].map(([code, ids]) => (knownLinks.has(code) ? ids.length : 1));
  const perCampaign = campaigns.map(
    ({ recipients, pictures }) => recipients.length + pictures.length + 1,
  );
  return [
    ...[...perLink, ...groupWrites(plan), ...templates.map(countTemplateWrites), ...perCampaign],
    ...[moved.length, blocks.size, erasures.length, settings.length, customers.length],
  ].reduce((sum, one) => sum + one, 0);
}

/**
 * A restore that stopped has saved records that are not in the backup, such as a block from a request
 * or for another address of the same person. But each of them is about an address or a link code that
 * the backup knows. So only somebody whom it does not know is certainly newer.
 */
function compareAge(records: RecordsByKind, now: CurrentRecords): RestoreSummary['current'] {
  const here = [...now.customers, ...now.unsubscribes, ...now.suppressions];
  if (here.length === 0) return 'empty';
  const known = new Set([
    ...[...records.customers, ...records.suppressions, ...records.movedAddresses].map(toId),
    ...[...records.unsubscribeLinks, ...records.unsubscribes].map(toId),
    ...records.unsubscribeLinks.flatMap(({ data }) => data['customerIds'] as string[]),
    ...records.customers.map(({ data }) => data['linkCode'] as string),
  ]);
  return here.every((one) => known.has(toId(one))) ? 'nothing-newer' : 'newer';
}

/** Customers with one link code but several addresses afterwards, when the backup has one of them. */
function countTwice(plan: RestorePlan): number {
  const known = new Set(plan.backup.records.customers.map(({ path }) => path));
  const byCode = Map.groupBy(customersAfter(plan), ({ data }) => data['linkCode']);
  return [...byCode.values()].filter(
    (same) => same.length > 1 && same.some(({ path }) => known.has(path)),
  ).length;
}
