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

const READ_ALL_STEP = 500;

/** Reads every customer once. `loadPage` reads at most `limit` of them, after the given one. */
export async function readAll(
  loadPage: (limit: number, after?: Customer) => Promise<Customer[]>,
): Promise<Customer[]> {
  const all: Customer[] = [];
  let page: Customer[];
  do {
    page = await loadPage(READ_ALL_STEP, all.at(-1));
    all.push(...page);
  } while (page.length === READ_ALL_STEP);
  return all;
}

export const customerCount = (count: number): string =>
  `${count.toLocaleString('en-US')} ${count === 1 ? 'customer' : 'customers'}`;
