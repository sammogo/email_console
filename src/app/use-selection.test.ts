// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { Customer } from '../modules/contacts/customers.ts';
import { useSelection } from './use-selection.ts';

afterEach(cleanup);

const customer = (id: string, linkCode: string): Customer => ({
  id,
  linkCode,
  email: `${id}@example.com`,
  firstName: '',
  lastName: '',
  createdAt: new Date(0),
});
/** Every customer at every address: the link code is the person, and the ID is the address. */
const ALL = ['x', 'y'].flatMap((id) => ['ana', 'bea', 'cleo'].map((code) => customer(id, code)));
/** All 64 selections that these can form, also impossible ones. */
const STARTS = Array.from({ length: 2 ** ALL.length }, (_, bits) =>
  ALL.filter((_one, index) => bits & (1 << index)),
);
const sorted = (customers: Iterable<Customer>) =>
  [...customers].map(({ id, linkCode }) => `${id} ${linkCode}`).sort();
type Selection = ReturnType<typeof useSelection>;
const after = (start: Customer[], change: (selection: Selection) => void) => {
  const { result, unmount } = renderHook(() => useSelection(start));
  act(() => change(result.current));
  const entries = sorted(result.current.customers.values());
  unmount();
  return entries;
};

describe('EC-021: a selection, for every start and every customer', () => {
  it('adding one replaces only her own entries', () => {
    for (const start of STARTS) {
      for (const one of ALL) {
        const others = start.filter(({ linkCode }) => linkCode !== one.linkCode);
        expect(after(start, ({ add }) => add([one]))).toEqual(sorted([...others, one]));
      }
    }
  });

  it('removing one takes out only that entry', () => {
    for (const start of STARTS) {
      for (const one of ALL) {
        const others = start.filter((entry) => entry !== one);
        expect(after(start, ({ remove }) => remove([one]))).toEqual(sorted(others));
      }
    }
  });

  it('replacing keeps exactly the given ones, and nobody for an empty list', () => {
    for (const all of STARTS) {
      expect(after(ALL, ({ replace }) => replace(all))).toEqual(sorted(all));
    }
  });
});
