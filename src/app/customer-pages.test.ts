import { expect, it } from 'vitest';
import type { Customer } from '../modules/contacts/customers.ts';
import { readAll } from './customer-pages.ts';

it.each([
  [0, [0]],
  [499, [499]],
  [500, [500, 0]],
  [1413, [500, 500, 413]],
])('EC-012: reads each of %i customers once', async (count, expectedSteps) => {
  const customers = Array.from({ length: count }, (_, id) => ({ id: `${id}` }) as Customer);
  const steps: number[] = [];
  const all = await readAll((limit, after) => {
    const start = after ? customers.indexOf(after) + 1 : 0;
    const page = customers.slice(start, start + limit);
    steps.push(page.length);
    return Promise.resolve(page);
  });
  expect(all).toEqual(customers);
  expect(steps).toEqual(expectedSteps);
});
