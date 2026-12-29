// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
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

  it('clearing takes out everyone', () => {
    for (const start of STARTS) expect(after(start, ({ clear }) => clear())).toEqual([]);
  });

  it('selecting all keeps exactly those who were read, and nobody for an empty list', async () => {
    for (const all of STARTS) {
      const { result, unmount } = renderHook(() => useSelection(ALL));
      await act(() => result.current.selectAll(() => Promise.resolve(all)));
      expect(sorted(result.current.customers.values())).toEqual(sorted(all));
      unmount();
    }
  });
});

describe('EC-021: selecting all customers with a slow connection', () => {
  const [ana, bea, cleo] = ALL as [Customer, Customer, Customer];
  /** Ana is selected, and everyone is being read. */
  const setUp = () => {
    const { result } = renderHook(() => useSelection([ana]));
    const onLoaded = vi.fn();
    const start = () => {
      const answer = Promise.withResolvers<Customer[]>();
      let done: Promise<void>;
      act(() => {
        done = result.current.selectAll(() => answer.promise, onLoaded);
      });
      const finish = (settle: () => void) =>
        act(async () => {
          settle();
          await done;
        });
      return {
        succeed: (all: Customer[]) => finish(() => answer.resolve(all)),
        fail: (error: Error) => finish(() => answer.reject(error)),
      };
    };
    const state = () => {
      const { customers, isReading, error } = result.current;
      return { entries: sorted(customers.values()), isReading, error };
    };
    return { result, onLoaded, start, state };
  };
  const quiet = { isReading: false, error: undefined };

  it('keeps the selection until the answer, and then hands everyone over once', async () => {
    const { onLoaded, start, state } = setUp();
    const read = start();
    expect(state()).toEqual({ entries: sorted([ana]), isReading: true, error: undefined });
    await read.succeed([bea, cleo]);
    expect(state()).toEqual({ entries: sorted([bea, cleo]), ...quiet });
    expect(onLoaded.mock.calls).toEqual([[[bea, cleo]]]);
  });

  it.each<[string, (selection: Selection) => void, Customer[]]>([
    ['adding', ({ add }) => add([bea]), [ana, bea]],
    ['removing', ({ remove }) => remove([ana]), []],
    ['clearing', ({ clear }) => clear(), []],
    ['cancelling', ({ cancelReading }) => cancelReading(), [ana]],
  ])('%s makes a late answer or failure do nothing', async (_name, change, expected) => {
    for (const end of ['succeed', 'fail'] as const) {
      const { result, onLoaded, start, state } = setUp();
      const read = start();
      act(() => change(result.current));
      expect(state()).toEqual({ entries: sorted(expected), ...quiet });
      if (end === 'succeed') await read.succeed(ALL);
      else await read.fail(new Error('Late.'));
      expect(state()).toEqual({ entries: sorted(expected), ...quiet });
      expect(onLoaded).not.toHaveBeenCalled();
    }
  });

  it('a late answer does not end a newer read', async () => {
    const { result, start, state } = setUp();
    const older = start();
    act(() => result.current.clear());
    const newer = start();
    await older.succeed(ALL);
    expect(state()).toEqual({ entries: [], isReading: true, error: undefined });
    await newer.succeed([bea]);
    expect(state()).toEqual({ entries: sorted([bea]), ...quiet });
  });

  it('reads once when it is asked twice', async () => {
    const { result, start, state } = setUp();
    const read = start();
    const again = vi.fn(() => Promise.resolve([cleo]));
    await act(() => result.current.selectAll(again));
    expect(again).not.toHaveBeenCalled();
    await read.succeed([bea]);
    expect(state()).toEqual({ entries: sorted([bea]), ...quiet });
  });

  it('keeps the selection after a failure, which the next change forgets', async () => {
    const { result, onLoaded, start, state } = setUp();
    const error = new Error('No connection.');
    await start().fail(error);
    expect(state()).toEqual({ entries: sorted([ana]), isReading: false, error });
    expect(onLoaded).not.toHaveBeenCalled();
    act(() => result.current.add([bea]));
    expect(state()).toEqual({ entries: sorted([ana, bea]), ...quiet });
  });
});
