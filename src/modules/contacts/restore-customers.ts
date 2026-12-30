/** Brings customers back from a backup. The names and groups in the backup replace the current ones. */
import { isSame } from '../../shared/is-same.ts';
import { searchText } from './customers.ts';

type Fields = Record<string, unknown>;
interface CustomerRecord {
  path: string;
  data: Fields;
}

/** By what the customers of a backup are known, newest first. */
export const newestFirst = (customers: CustomerRecord[]): CustomerRecord[] =>
  customers.toSorted((a, b) => createdAt(b) - createdAt(a));

const createdAt = ({ data }: CustomerRecord): number => {
  const date = data['createdAt'];
  return date instanceof Date ? date.getTime() : 0;
};

/**
 * Everybody in the backup whom a restore brings back or changes, each address once. `deleted` has the
 * link codes that customers have in the backup and who were deleted on purpose, also when they had
 * another code by then. Whoever was added again has a new code. When both are in the file, because it
 * happened while the backup was made, the newer one counts.
 */
export function customersToRestore(
  customers: CustomerRecord[],
  deleted: ReadonlySet<unknown>,
): CustomerRecord[] {
  const byPath = new Map<string, CustomerRecord>();
  for (const customer of newestFirst(customers)) {
    if (deleted.has(customer.data['linkCode']) || byPath.has(customer.path)) continue;
    byPath.set(customer.path, customer);
  }
  return [...byPath.values()];
}

/**
 * How many deleted customers of the backup are not there after the restore. Each is counted once,
 * also with two addresses. Whoever was added again is there, so she is not left out.
 */
export function countLeftOut(
  customers: CustomerRecord[],
  deleted: ReadonlySet<unknown>,
  after: CustomerRecord[],
): number {
  const paths = new Set(after.map(({ path }) => path));
  const codes = new Set(after.map(({ data }) => data['linkCode']));
  const leftOut = customers.filter(
    ({ path, data: { linkCode } }) =>
      deleted.has(linkCode) && !codes.has(linkCode) && !paths.has(path),
  );
  return new Set(leftOut.map(({ data }) => data['linkCode'])).size;
}

/**
 * The customer as she must be saved, which can be exactly as she is now. Whoever has the address now
 * keeps her link code, because another one would break the links in her emails. She also stays in the
 * groups that the backup does not know.
 */
export function restoreCustomer(
  saved: Fields,
  current: Fields | undefined,
  groupsInBackup: ReadonlySet<string>,
): Fields {
  const firstName = saved['firstName'] as string;
  const lastName = saved['lastName'] as string;
  const names = {
    ...{ firstName, lastName },
    firstNameLower: searchText(firstName),
    lastNameLower: searchText(lastName),
  };
  if (!current) return { ...saved, ...names };
  const { neutralGreeting: _choice, groupIds: before, ...kept } = current;
  const newer = toList(before).filter((id) => !groupsInBackup.has(id));
  const after = [...new Set([...toList(saved['groupIds']), ...newer])];
  // Their order means nothing.
  const isUnchanged = isSame(after.toSorted(), toList(before).toSorted());
  const groupIds = isUnchanged ? before : after;
  return {
    ...kept,
    ...names,
    ...(saved['neutralGreeting'] === true && { neutralGreeting: true }),
    ...(groupIds !== undefined && { groupIds }),
  };
}

const toList = (groupIds: unknown): string[] =>
  Array.isArray(groupIds) ? (groupIds as string[]) : [];
