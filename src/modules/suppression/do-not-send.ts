import type { Clock } from '../../shared/clock.ts';
import { isValidAddress } from './address.ts';

/** Why an address is blocked. It holds no name or address, so it stays when a customer is deleted. */
export interface Suppression {
  unsubscribedAt?: Date;
  /** How she unsubscribed. It is always saved together with the date. */
  unsubscribedVia?: string;
  bouncedAt?: Date;
}

/** An entry as it was read. Undefined means that there is certainly no entry. */
export type Entry = Suppression | 'damaged' | undefined;

export interface SuppressionStore {
  /** Throws when the entry could not be read. Never treat that as "no entry". */
  get(customerId: string): Promise<Entry>;
  /** Reads all entries at once, by customer ID. Throws when they could not be read. */
  list(): Promise<ReadonlyMap<string, Entry>>;
  /**
   * Reads, changes and saves an entry in one step, and returns the result. `change` can run again
   * when another device saves meanwhile. Returning the same entry saves nothing, and returning
   * undefined deletes it.
   */
  update(customerId: string, change: (entry: Entry) => Entry): Promise<Entry>;
}

export interface SuppressionServices {
  suppressions: SuppressionStore;
  clock: Clock;
}

export type BlockReason = 'unsubscribed' | 'bounced' | 'invalid-address' | 'damaged-entry';

/** The only answer to "may she receive a campaign?". It gives every reason why not. */
export function checkRecipient(
  address: string,
  entry: Entry,
): { mayReceive: boolean; reasons: BlockReason[] } {
  const reasons: BlockReason[] = [];
  if (entry !== undefined) {
    const { unsubscribedAt, bouncedAt } = entry === 'damaged' ? {} : entry;
    if (unsubscribedAt) reasons.push('unsubscribed');
    if (bouncedAt) reasons.push('bounced');
    // An entry exists for a reason, so one without a reason blocks her too.
    if (reasons.length === 0) reasons.push('damaged-entry');
  }
  if (!isValidAddress(address)) reasons.push('invalid-address');
  return { mayReceive: reasons.length === 0, reasons };
}

/** Checks the fields of a saved entry, with dates as Date. */
export function readEntry(data: Record<string, unknown>): Suppression | 'damaged' {
  const { unsubscribedAt, unsubscribedVia, bouncedAt } = data;
  const entry: Suppression = {};
  if (unsubscribedAt !== undefined || unsubscribedVia !== undefined) {
    if (!(unsubscribedAt instanceof Date) || typeof unsubscribedVia !== 'string') return 'damaged';
    entry.unsubscribedAt = unsubscribedAt;
    entry.unsubscribedVia = unsubscribedVia;
  }
  if (bouncedAt !== undefined) {
    if (!(bouncedAt instanceof Date)) return 'damaged';
    entry.bouncedAt = bouncedAt;
  }
  return Object.keys(entry).length > 0 ? entry : 'damaged';
}

/**
 * The entry for the new address of a customer, so that a change never makes her reachable again.
 * What the new address already has stays. With a damaged entry the reasons are not certain, so the
 * address must not change then.
 */
export function carryOver(from: Entry, to: Entry): Entry {
  if (from === 'damaged' || to === 'damaged') return 'damaged';
  return from ? { ...from, ...to } : to;
}

/**
 * Blocks an address that bounced. The first date stays. It belongs to this address only, so it is
 * also right when the customer has another address by now.
 */
export const markBounced = ({ suppressions, clock }: SuppressionServices, customerId: string) =>
  suppressions.update(customerId, (entry) =>
    entry === 'damaged' || entry?.bouncedAt ? entry : { ...entry, bouncedAt: clock.now() },
  );

/** Removes only the bounce. An unsubscribed customer stays blocked. */
export const undoBounced = ({ suppressions }: SuppressionServices, customerId: string) =>
  suppressions.update(customerId, (entry) => {
    if (entry === 'damaged' || !entry?.bouncedAt) return entry;
    const { bouncedAt: _removed, ...rest } = entry;
    return rest.unsubscribedAt ? rest : undefined;
  });

/** The link code tells whether an ID still belongs to her, because her address can change. */
export interface CustomerKey {
  id: string;
  linkCode: string;
}

export interface CurrentCustomers {
  /**
   * Changes the entries of all addresses that the customer has had, in one step. Returns the entry
   * of her current address. When she no longer has this ID, it saves nothing and returns
   * "changed-elsewhere". `change` works as in SuppressionStore.update(), but deletes nothing.
   */
  changeEntries(
    customer: CustomerKey,
    change: (entry: Entry) => Entry,
  ): Promise<Entry | 'changed-elsewhere'>;
}

/** Adds an unsubscribe. An earlier one stays with its date, and a damaged entry stays as it is. */
export const withUnsubscribe = (
  entry: Entry,
  unsubscribedAt: Date,
  unsubscribedVia: 'owner' | 'import' | 'link',
): Entry =>
  entry === 'damaged' || entry?.unsubscribedAt
    ? entry
    : { ...entry, unsubscribedAt, unsubscribedVia };

/**
 * Blocks a customer who asked the owner to stop, with every address she has had. Otherwise a file
 * with an earlier address could reach her again. This is permanent, and the first dates stay.
 * It is refused when her address was changed meanwhile, because she would stay reachable there.
 */
export const unsubscribe = (
  { customers, clock }: { customers: CurrentCustomers; clock: Clock },
  customer: CustomerKey,
) => customers.changeEntries(customer, (entry) => withUnsubscribe(entry, clock.now(), 'owner'));
