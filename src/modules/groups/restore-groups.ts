/** Brings groups back from a backup, although two groups can never have the same name. */
import { MAX_NAME_LENGTH, nameKey, type Group } from './groups.ts';

/** "Loyal", then "Loyal (2)". The end of a long name is cut off to make room. */
export function numberedName(name: string, number: number): string {
  if (number === 1) return name;
  const ending = ` (${number})`;
  // An emoji can have two halves, and half of one cannot be saved.
  const start = name.slice(0, MAX_NAME_LENGTH - ending.length).replace(/[\uD800-\uDBFF]$/, '');
  return start.trimEnd() + ending;
}

/**
 * How many records one change saves or removes. A new group has an entry for its name, and another
 * name also ends the old entry. Only other capitals are no other name.
 */
export function countGroupWrites(name: string, current: string | undefined): number {
  if (current === undefined) return 2;
  return nameKey(current) === nameKey(name) ? 1 : 3;
}

export interface RestoredGroups {
  /** The groups to save, with their new names, in this order. */
  changes: (Group & { isNew: boolean })[];
  /** Another group uses the name in the backup, so these keep the name that they have now. */
  kept: Group[];
}

/**
 * The names in the backup replace the current ones. A group that no longer exists comes back with a
 * number when another group uses its name by now.
 */
export function groupsToRestore(backup: Group[], current: Group[]): RestoredGroups {
  const names = new Map(current.map(({ id, name }) => [id, name]));
  const isTaken = (name: string, id: string) =>
    [...names].some(([other, used]) => other !== id && nameKey(used) === nameKey(name));
  const changes: RestoredGroups['changes'] = [];
  const save = (group: Group) => {
    changes.push({ ...group, isNew: !names.has(group.id) });
    names.set(group.id, group.name);
  };

  let open = backup.filter(({ id, name }) => names.get(id) !== name);
  let before: number;
  // Each change can free a name that another group is waiting for.
  do {
    before = open.length;
    open = open.filter((group) => {
      if (isTaken(group.name, group.id)) return true;
      save(group);
      return false;
    });
  } while (open.length < before);

  const kept: Group[] = [];
  for (const { id, name } of open) {
    const now = names.get(id);
    if (now !== undefined) {
      kept.push({ id, name: now });
      continue;
    }
    let number = 2;
    while (isTaken(numberedName(name, number), id)) number += 1;
    save({ id, name: numberedName(name, number) });
  }
  return { changes, kept };
}
