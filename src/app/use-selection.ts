import { useState } from 'react';
import type { Customer } from '../modules/contacts/customers.ts';

export interface Selection {
  /** By ID. It also holds selected customers that are not visible at the moment. */
  customers: ReadonlyMap<string, Customer>;
  /** Adds these customers to the selection, or takes them out. The others stay as they are. */
  change: (customers: Customer[], isSelected: boolean) => void;
  /** Selects exactly these customers. */
  replace: (customers: Customer[]) => void;
}

const byId = (customers: Customer[]) =>
  new Map(customers.map((customer) => [customer.id, customer]));

/** Keep this above the search and the lists, so that the selection stays when they change. */
export function useSelection(): Selection {
  const [customers, setCustomers] = useState<ReadonlyMap<string, Customer>>(new Map());
  return {
    customers,
    change: (some, isSelected) =>
      setCustomers((before) => {
        const after = new Map(before);
        for (const customer of some) {
          if (isSelected) after.set(customer.id, customer);
          else after.delete(customer.id);
        }
        return after;
      }),
    replace: (all) => setCustomers(byId(all)),
  };
}
