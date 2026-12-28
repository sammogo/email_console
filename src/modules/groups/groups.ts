import { toHex } from '../../shared/hex.ts';
import type { CustomerStore } from '../contacts/customers.ts';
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

const MAX_NAME_LENGTH = 60;
/** Firestore can count each change of a list as two writes, and one step allows 500. */
const CUSTOMERS_PER_STEP = 250;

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
