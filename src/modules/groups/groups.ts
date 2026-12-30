import { toHex } from '../../shared/hex.ts';
import type { CustomerStore } from '../contacts/customers.ts';
import type { CustomerKey } from '../suppression/do-not-send.ts';
import type { RandomBytes } from '../suppression/link-code.ts';

export interface Group {
  /** Random, so that a rename changes nothing at the customers. */
  id: string;
  name: string;
}

/** Two names are the same when nameKey() makes them equal. A store never holds a name twice. */
export interface GroupStore {
  /** Returns false, and changes nothing, when the name is taken. */
  add(group: Group): Promise<boolean>;
  get(id: string): Promise<Group | undefined>;
  /** Reads all groups, in any order. */
  list(): Promise<Group[]>;
  /** Changes nothing unless it returns "saved". */
  rename(group: Group): Promise<RenameStatus>;
  /** Deletes only the group and frees its name. Does nothing when the group is already gone. */
  remove(id: string): Promise<void>;
}

export type RenameStatus = 'saved' | 'taken' | 'missing';
export type SaveGroupResult =
  | { status: 'saved'; group: Group }
  | { status: Exclude<RenameStatus, 'saved'> | 'empty-name' | 'name-too-long' };

export interface GroupServices {
  groups: GroupStore;
  customers: CustomerStore;
  randomBytes: RandomBytes;
}

export interface SizedGroup extends Group {
  size: number;
}

export const MAX_NAME_LENGTH = 60;
/** Firestore can count each change of a list as two writes, and one step allows 500. */
const CUSTOMERS_PER_STEP = 250;
/** One less, because this step also checks the group itself. */
const CHANGES_PER_STEP = CUSTOMERS_PER_STEP - 1;

/** Capitals make no difference between names. Expects a name as it is saved. */
export const nameKey = (name: string): string => name.toLowerCase();

export const sortByName = <T extends Group>(groups: T[]): T[] =>
  groups.toSorted((a, b) => a.name.localeCompare(b.name));

async function save(
  { id, name: typed }: Group,
  store: (group: Group) => Promise<RenameStatus>,
): Promise<SaveGroupResult> {
  // Names that look the same must be the same. A web page shows several spaces as one, and an accent
  // can be a part of its letter or a separate character, which NFC joins.
  const name = typed.normalize('NFC').trim().replace(/\s+/g, ' ');
  if (!name) return { status: 'empty-name' };
  if (name.length > MAX_NAME_LENGTH) return { status: 'name-too-long' };
  const group = { id, name };
  const status = await store(group);
  return status === 'saved' ? { status, group } : { status };
}

export const createGroup = (
  { groups, randomBytes }: Pick<GroupServices, 'groups' | 'randomBytes'>,
  name: string,
): Promise<SaveGroupResult> =>
  save({ id: toHex(randomBytes(16)), name }, async (group) =>
    (await groups.add(group)) ? 'saved' : 'taken',
  );

export const renameGroup = (
  { groups }: Pick<GroupServices, 'groups'>,
  id: string,
  name: string,
): Promise<SaveGroupResult> => save({ id, name }, (group) => groups.rename(group));

/** Gives all groups with their sizes, without reading the customers. */
export async function groupsWithSizes({
  groups,
  customers,
}: Pick<GroupServices, 'groups' | 'customers'>): Promise<SizedGroup[]> {
  const sized = (await groups.list()).map(async (group) => ({
    ...group,
    size: await customers.countInGroup(group.id),
  }));
  return sortByName(await Promise.all(sized));
}

/** What happened to each of the customers. */
export interface GroupReport<T> {
  changed: T[];
  /** They were already in the group, or already out of it. */
  unchanged: T[];
  /** They were deleted or got another address meanwhile, so nothing was saved for them. */
  missing: T[];
  /** Nothing is known to be saved for them, because of the problem. Trying again is safe. */
  rest: T[];
  problem?: 'group-missing' | { error: unknown };
}

/**
 * Puts many customers in a group or takes them out, in several steps. When a step fails, the
 * earlier ones stay saved. When the group is gone nobody is in it, so then everyone is in `rest`.
 */
export async function changeGroup<T extends CustomerKey>(
  { customers: store }: Pick<GroupServices, 'customers'>,
  customers: T[],
  groupId: string,
  isMember: boolean,
): Promise<GroupReport<T>> {
  const done = { changed: [] as T[], unchanged: [] as T[], missing: [] as T[] };
  for (let start = 0; start < customers.length; start += CHANGES_PER_STEP) {
    const step = customers.slice(start, start + CHANGES_PER_STEP);
    try {
      const results = await store.setManyInGroup(step, groupId, isMember);
      if (results === 'group-missing') {
        return { changed: [], unchanged: [], missing: [], rest: customers, problem: results };
      }
      results.forEach((result, index) => done[result].push(step[index]!));
    } catch (error) {
      return { ...done, rest: customers.slice(start), problem: { error } };
    }
  }
  return { ...done, rest: [] };
}

/**
 * Takes all customers out of the group, and then deletes it. The group itself goes last, so that
 * it is still there to delete again when this stops halfway.
 */
export async function deleteGroup(
  { groups, customers }: Pick<GroupServices, 'groups' | 'customers'>,
  id: string,
): Promise<void> {
  let removed: number;
  do {
    removed = await customers.emptyGroup(id, CUSTOMERS_PER_STEP);
  } while (removed > 0);
  await groups.remove(id);
}
