import { useRef, useState } from 'react';
import type { Customer } from '../modules/contacts/customers.ts';
import type { CustomerKey } from '../modules/suppression/do-not-send.ts';

/** A saved selection holds only the keys, so that opening it does not read every customer. */
export interface Selection<T extends CustomerKey = Customer> {
  /** By selectionKey(). It also holds selected customers that are not visible at the moment. */
  customers: ReadonlyMap<string, T>;
  /** Adds these customers. Each replaces her own entries with an earlier address. */
  add: (customers: Customer[]) => void;
  /** Takes out exactly these entries. All others stay as they are. */
  remove: (entries: CustomerKey[]) => void;
  clear: () => void;
  /**
   * Selects exactly the customers that `loadAll` reads. Every other change cancels this, and then
   * its late answer or failure does nothing. `onLoaded` also receives only an answer that counts.
   */
  selectAll: (
    loadAll: () => Promise<Customer[]>,
    onLoaded?: (all: Customer[]) => void,
  ) => Promise<void>;
  /** True while selectAll() reads. What uses the selection must wait, because it will change. */
  isReading: boolean;
  /** Why the last selectAll() failed. The next change forgets it. */
  error: unknown;
  /** Stops selectAll() and keeps the selection as it is. */
  cancelReading: () => void;
}

/**
 * An ID alone is not enough, because it belongs to an address. When addresses change, a saved
 * selection can hold two customers with one ID, or one customer with two IDs. It sorts by ID.
 */
export const selectionKey = ({ id, linkCode }: CustomerKey): string => `${id} ${linkCode}`;

const byKey = <T extends CustomerKey>(customers: T[]): ReadonlyMap<string, T> =>
  new Map(customers.map((customer) => [selectionKey(customer), customer]));

/** Keep this above the search and the lists, so that the selection stays when they change. */
export function useSelection<T extends CustomerKey = Customer>(
  start: T[] = [],
): Selection<T | Customer> {
  type Entries = ReadonlyMap<string, T | Customer>;
  const [customers, setCustomers] = useState<Entries>(() => byKey(start));
  const [isReading, setIsReading] = useState(false);
  const [error, setError] = useState<unknown>();
  /** The read whose answer counts. A ref, because a change can also come from an older render. */
  const activeRead = useRef<symbol>(undefined);

  const endReading = (failure?: unknown) => {
    activeRead.current = undefined;
    setIsReading(false);
    setError(failure);
  };
  /** Every change goes through here, so that none can be undone by a late answer. */
  const change = (next: (before: Entries) => Entries) => {
    endReading();
    setCustomers(next);
  };

  return {
    customers,
    isReading,
    error,
    cancelReading: () => endReading(),
    add: (some) =>
      change((before) => {
        const codes = new Set(some.map(({ linkCode }) => linkCode));
        const others = [...before.values()].filter(({ linkCode }) => !codes.has(linkCode));
        return byKey<T | Customer>([...others, ...some]);
      }),
    remove: (entries) =>
      change((before) => {
        const after = new Map(before);
        for (const entry of entries) after.delete(selectionKey(entry));
        return after;
      }),
    clear: () => change(() => new Map()),
    selectAll: async (loadAll, onLoaded) => {
      if (activeRead.current) return;
      const thisRead = Symbol('read');
      activeRead.current = thisRead;
      setIsReading(true);
      setError(undefined);
      try {
        const all = await loadAll();
        if (activeRead.current !== thisRead) return;
        change(() => byKey(all));
        onLoaded?.(all);
      } catch (failure) {
        if (activeRead.current === thisRead) endReading(failure);
      }
    },
  };
}
