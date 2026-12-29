import { useState } from 'react';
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
  /** Selects exactly these customers. */
  replace: (customers: Customer[]) => void;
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
  const [customers, setCustomers] = useState(() => byKey<T | Customer>(start));
  return {
    customers,
    add: (some) =>
      setCustomers((before) => {
        const codes = new Set(some.map(({ linkCode }) => linkCode));
        const others = [...before.values()].filter(({ linkCode }) => !codes.has(linkCode));
        return byKey<T | Customer>([...others, ...some]);
      }),
    remove: (entries) =>
      setCustomers((before) => {
        const after = new Map(before);
        for (const entry of entries) after.delete(selectionKey(entry));
        return after;
      }),
    replace: (all) => setCustomers(byKey(all)),
  };
}
