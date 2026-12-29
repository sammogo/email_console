/** Works out who receives a campaign. A mistake here emails the wrong people. */
import { inSteps } from '../../shared/in-steps.ts';
import { GROUPS_PER_READ, type Customer, type CustomerStore } from '../contacts/customers.ts';
import type { GroupStore } from '../groups/groups.ts';
import {
  checkRecipient,
  type BlockReason,
  type Entry,
  type SuppressionStore,
} from '../suppression/do-not-send.ts';

/** The owner's choice. An excluded group also wins over a customer who was selected by hand. */
export interface Audience {
  /** Already contains every group and every selected customer. */
  everyone: boolean;
  groupIds: string[];
  customerIds: string[];
  /**
   * The link code of each selected customer, in the order of `customerIds`. An ID belongs to an
   * address, so without the code somebody who gets that address later would be chosen instead.
   */
  linkCodes: string[];
  excludedGroupIds: string[];
}

export type SkipReason = BlockReason | 'excluded-group';

export interface SkippedCustomer {
  customer: Customer;
  /** Only the first reason, so that each customer is counted once. */
  reason: SkipReason;
}

/** Each chosen customer is once in `recipients` or once in `skipped`, in no special order. */
export interface WorkedOut {
  recipients: Customer[];
  skipped: SkippedCustomer[];
  /** Chosen or excluded, but no longer in the database. They count nowhere. */
  missing: {
    groupIds: string[];
    /** They were deleted, or have another address by now. One ID for each of them. */
    customerIds: string[];
  };
}

export interface RecipientServices {
  customers: CustomerStore;
  groups: GroupStore;
  suppressions: SuppressionStore;
}

/** Fails when anything could not be read, so the result is never a part of the list. */
export async function workOutRecipients(
  { customers, groups, suppressions }: RecipientServices,
  { everyone, ...chosen }: Audience,
): Promise<WorkedOut> {
  const groupIds = new Set(everyone ? [] : chosen.groupIds);
  /** A customer who was selected again after her address changed is here with each ID. */
  const selectedKeys = everyone
    ? []
    : chosen.customerIds.map((id, index) => ({ id, linkCode: chosen.linkCodes[index] }));
  const excludedIds = new Set(chosen.excludedGroupIds);

  // Customers can keep the ID of a deleted group, so only groups that still exist count.
  const missingGroups = new Set<string>();
  await Promise.all(
    [...new Set([...groupIds, ...excludedIds])].map(async (id) => {
      if (!(await groups.get(id))) missingGroups.add(id);
    }),
  );
  for (const id of missingGroups) {
    groupIds.delete(id);
    excludedIds.delete(id);
  }

  // One after another, because newestOnly() needs them in the order of reading.
  const read = everyone ? await customers.listAll() : [];
  for (const step of inSteps([...groupIds], GROUPS_PER_READ)) {
    read.push(...(await customers.listInGroups(step)));
  }
  const chosenCodes = new Set([...read, ...selectedKeys].map(({ linkCode }) => linkCode));
  /** The selected keys of customers who are not among these records under any ID. */
  const notIn = (records: Customer[]) => {
    const codes = new Set<string | undefined>(records.map(({ linkCode }) => linkCode));
    return selectedKeys.filter(({ linkCode }) => !codes.has(linkCode));
  };
  const selected = await customers.getMany(notIn(read).map(({ id }) => id));
  // By link code, so that a customer with several IDs is missing once.
  const missing = new Map(notIn([...read, ...selected]).map(({ id, linkCode }) => [linkCode, id]));

  // This comes last, so that it includes who unsubscribed while the customers were read.
  const entries = await suppressions.list();

  const result: WorkedOut = {
    recipients: [],
    skipped: [],
    missing: { groupIds: [...missingGroups], customerIds: [...missing.values()] },
  };
  for (const customer of newestOnly([...read, ...selected])) {
    // Somebody else has the address of a selected customer by now.
    if (!chosenCodes.has(customer.linkCode)) continue;
    const reason = skipReason(customer, entries.get(customer.id), excludedIds);
    if (reason) result.skipped.push({ customer, reason });
    else result.recipients.push(customer);
  }
  return result;
}

/**
 * Leaves out each record that is out of date, because a later one has the same link code or the
 * same address. Between two reads, a customer can move to another address, even to one that
 * belonged to a customer who was deleted. Expects the records in the order of reading.
 */
function newestOnly(read: Customer[]): Customer[] {
  const seen = new Set<string>();
  const newest = read.toReversed().filter(({ id, linkCode }) => {
    const keys = [`id ${id}`, `code ${linkCode}`];
    const isNew = !keys.some((key) => seen.has(key));
    // Also those of a record that is left out, because it is still newer than the ones before it.
    for (const key of keys) seen.add(key);
    return isNew;
  });
  return newest.reverse();
}

/** The order is: what the do-not-send list says, an excluded group, an invalid address. */
function skipReason(
  { email, groupIds = [] }: Customer,
  entry: Entry,
  excludedIds: ReadonlySet<string>,
): SkipReason | undefined {
  const [first] = checkRecipient(email, entry).reasons;
  const isListed = first !== undefined && first !== 'invalid-address';
  return !isListed && groupIds.some((id) => excludedIds.has(id)) ? 'excluded-group' : first;
}
