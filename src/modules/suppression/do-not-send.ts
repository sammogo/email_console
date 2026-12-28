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

/** Blocks a customer whose address bounced. The first date stays. */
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

/** Blocks a customer who asked the owner to stop. This is permanent, and the first date stays. */
export const unsubscribe = ({ suppressions, clock }: SuppressionServices, customerId: string) =>
  suppressions.update(customerId, (entry) =>
    entry === 'damaged' || entry?.unsubscribedAt
      ? entry
      : { ...entry, unsubscribedAt: clock.now(), unsubscribedVia: 'owner' },
  );
