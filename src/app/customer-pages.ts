import type { Customer } from '../modules/contacts/customers.ts';

export const PAGE_SIZE = 50;

/** The customers read so far, and how many there are in total. */
export interface Loaded {
  total: number;
  customers: Customer[];
}

export function withNextPage(shown: Loaded, more: Customer[]): Loaded {
  // With a wrong clock, a customer who was just added can come up again.
  const known = new Set(shown.customers.map(({ id }) => id));
  const customers = [...shown.customers, ...more.filter(({ id }) => !known.has(id))];
  // After the last page, the list is more up to date than the first count.
  return { total: more.length < PAGE_SIZE ? customers.length : shown.total, customers };
}

export const customerCount = (count: number): string =>
  `${count.toLocaleString('en-US')} ${count === 1 ? 'customer' : 'customers'}`;
