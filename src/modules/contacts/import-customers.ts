/** Saves the customers of a checked file. Importing the same file again is always safe. */
import { customerId } from '../suppression/address.ts';
import type { Entry, Suppression } from '../suppression/do-not-send.ts';
import { unsubscribeAll } from '../suppression/import-status.ts';
import { newLinkCode } from '../suppression/link-code.ts';
import { fillNames, type CombinedCustomer } from '../suppression/same-address.ts';
import { fullName, type AddServices, type Customer } from './customers.ts';

/** One address of a file. */
export interface ImportItem {
  /** The ID that belongs to the address. */
  id: string;
  /** She is saved like this when nobody has the address. Missing when it is only blocked. */
  customer?: Customer;
  /** The time of the import. Set when the file says "Unsubscribed". */
  unsubscribedAt?: Date;
}
export type ImportResult = 'added' | 'updated' | 'unchanged' | 'only-blocked';

/** What the database holds for the address of an item. */
export interface SavedItem {
  customer: Customer | undefined;
  /** True when nobody has the address, because its customer has another address now. */
  moved: boolean;
  /**
   * The do-not-send entry of this address, and of every other address that its customer has had.
   * Empty for an item without `unsubscribedAt`, which changes no entry.
   */
  entries: { id: string; entry: Entry }[];
}
/** What must be saved for one item. Everything that is missing stays as it is. */
export interface ImportChange {
  result: ImportResult;
  add?: Customer;
  update?: Customer;
  blocks: { id: string; entry: Suppression }[];
}

export interface ImportStore {
  /**
   * Reads what is saved for these items, asks decideImport() and saves all of it in one step, or
   * nothing. Takes at most ITEMS_PER_STEP items with different IDs. Returns the results in the same
   * order, but only for the first items when all of them do not fit in one step. When the answer to
   * a save was lost, the results are still those of that save.
   */
  saveImport(items: ImportItem[]): Promise<ImportResult[]>;
}

/** Firestore saves or checks at most 500 records in one step. */
export const RECORDS_PER_STEP = 500;
/** A new address needs up to 4: a customer, her link, her block, and whether someone moved away. */
export const ITEMS_PER_STEP = RECORDS_PER_STEP / 4;

/** Names that are already saved win, and the choice for a neutral greeting stays. */
function fillIn(saved: Customer, file: Customer): Customer {
  if (saved.neutralGreeting) return saved;
  if (file.neutralGreeting) return fullName(saved) ? saved : { ...saved, neutralGreeting: true };
  const { firstName, lastName } = fillNames(saved, file);
  return firstName === saved.firstName && lastName === saved.lastName
    ? saved
    : { ...saved, firstName, lastName };
}

/** Compares an item with what is saved now, which can differ from the time of the preview. */
export function decideImport(
  { customer, unsubscribedAt }: ImportItem,
  saved: SavedItem,
): ImportChange {
  const blocks = unsubscribedAt ? unsubscribeAll(saved.entries, unsubscribedAt) : [];
  const known = blocks.length > 0 ? 'updated' : 'unchanged';
  if (!customer) return { result: 'only-blocked', blocks };
  // She is in the list with her new address, so adding this one would make her a second customer.
  if (saved.moved) return { result: known, blocks };
  if (!saved.customer) return { result: 'added', add: customer, blocks };
  // Nobody else has this new code, so the answer to an earlier try was lost.
  if (saved.customer.linkCode === customer.linkCode) return { result: 'added', blocks };
  const filled = fillIn(saved.customer, customer);
  if (filled === saved.customer) return { result: known, blocks };
  return { result: 'updated', update: filled, blocks };
}

export interface ImportProgress {
  added: number;
  updated: number;
  unchanged: number;
  /** How many addresses are finished. This includes addresses that are only blocked. */
  finished: number;
  total: number;
}
export interface ImportReport extends ImportProgress {
  /** Set when the import stopped early. The finished addresses stay saved. */
  failure?: { error: unknown };
}
export type ImportServices = Omit<AddServices, 'customers'> & { customers: ImportStore };

/**
 * Saves the customers and blocks the addresses from unsubscribedAddresses(), some of which can
 * belong to no customer. `onProgress` is called before the first step and after every step.
 */
export async function importCustomers(
  { customers: store, clock, sha256, randomBytes }: ImportServices,
  customers: CombinedCustomer[],
  unsubscribed: ReadonlySet<string>,
  onProgress: (progress: ImportProgress) => void,
): Promise<ImportReport> {
  const now = clock.now();
  const inFile = new Map(customers.map((customer) => [customer.email, customer]));
  // Blocked addresses come first, so that they are saved even when the import stops early.
  const addresses = [...new Set([...unsubscribed, ...inFile.keys()])];

  const toItem = async (email: string): Promise<ImportItem> => {
    const id = await customerId(email, sha256);
    const found = inFile.get(email);
    return {
      id,
      ...(found && {
        customer: {
          id,
          email,
          firstName: found.firstName,
          lastName: found.lastName,
          linkCode: newLinkCode(randomBytes),
          createdAt: now,
          ...(found.neutralGreeting && { neutralGreeting: true }),
        },
      }),
      ...(unsubscribed.has(email) && { unsubscribedAt: now }),
    };
  };

  const counts = { added: 0, updated: 0, unchanged: 0, 'only-blocked': 0 };
  let finished = 0;
  const progress = (): ImportProgress => {
    const { added, updated, unchanged } = counts;
    return { added, updated, unchanged, finished, total: addresses.length };
  };
  onProgress(progress());
  try {
    while (finished < addresses.length) {
      const step = addresses.slice(finished, finished + ITEMS_PER_STEP);
      const results = await store.saveImport(await Promise.all(step.map(toItem)));
      for (const result of results) counts[result] += 1;
      finished += results.length;
      onProgress(progress());
    }
  } catch (error) {
    return { ...progress(), failure: { error } };
  }
  return progress();
}
