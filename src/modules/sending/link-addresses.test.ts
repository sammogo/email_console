import { describe, expect, it } from 'vitest';
import { addressesOf, withRecords } from './link-addresses.ts';

const EARLY = '2026-01-05T09:00:00Z';
const LATE = '2026-01-05T09:00:00.000001Z';

/**
 * `links` are the addresses of each code, `customers` and `moved` the code for each address. All
 * moves came right after the last change of the links, unless `movedAt` says something else.
 */
const find = (
  code: string,
  records: {
    links?: Record<string, unknown>;
    customers?: Record<string, unknown>;
    moved?: Record<string, unknown>;
  },
  movedAt = LATE,
) => {
  const saved = new Map<string, { updateTime: string; data: Record<string, unknown> }>();
  const add = (name: string, field: string, all: object = {}, updateTime = EARLY) => {
    for (const [id, value] of Object.entries(all)) {
      saved.set(`${name}/${id}`, { updateTime, data: { [field]: value as unknown } });
    }
  };
  add('unsubscribeLinks', 'customerIds', records.links);
  add('customers', 'linkCode', records.customers);
  add('movedAddresses', 'linkCode', records.moved, movedAt);
  const read = (paths: string[]) =>
    paths.map((path) => {
      const record = saved.get(path);
      return record && { path, ...record };
    });
  const { ids, isDamaged } = withRecords(read, (get) => addressesOf(code, get));
  return [[...ids], isDamaged];
};

describe('EC-028: whom a request concerns', () => {
  it('AC-6: every address of the link, also the old one that nobody has now', () => {
    const moved = { old: 'c1' };
    const links = { c1: ['old', 'new'] };
    expect(find('c1', { links, customers: { new: 'c1' }, moved })).toEqual([['old', 'new'], false]);
  });

  it('nobody when no customer has the code', () => {
    expect(find('c1', {})).toEqual([[], false]);
  });

  it('only the customer who has the address, and not the one who had it by mistake', () => {
    const links = { c1: ['bea', 'ana'], c2: ['bea'] };
    const customers = { ana: 'c1', bea: 'c2' };
    expect(find('c2', { links, customers, moved: { bea: 'c1' } })).toEqual([['bea'], false]);
  });

  it.each([EARLY, '2026-01-05T08:59:59.9Z'])(
    'not the one who had the address by mistake before, also after she was deleted (%s)',
    (movedAt) => {
      const links = { c1: ['bea', 'ana'], c2: ['bea'] };
      const records = { links, customers: { ana: 'c1' }, moved: { bea: 'c1' } };
      expect(find('c2', records, movedAt)).toEqual([['bea'], false]);
    },
  );

  it('not the next customer with her old address, who then moved, because she was not deleted', () => {
    const links = { c1: ['a', 'b'], c2: ['a', 'x'] };
    const customers = { b: 'c1', x: 'c2' };
    expect(find('c1', { links, customers, moved: { a: 'c2' } })).toEqual([['a', 'b'], false]);
  });

  it('every address of the link itself, also one that another customer has now', () => {
    // Emails with this link went to Bea's address, so she can be the one who pressed the button.
    const links = { c1: ['bea', 'ana'], c2: ['bea', 'bea2'] };
    const customers = { ana: 'c1', bea: 'c2' };
    const expected = [['bea', 'ana'], false];
    expect(find('c1', { links, customers, moved: { bea: 'c1' } })).toEqual(expected);
  });

  it('the new address of somebody who was added again, and moved after that', () => {
    const links = { c1: ['a'], c2: ['a', 'b'] };
    expect(find('c1', { links, customers: { b: 'c2' }, moved: { a: 'c2' } })).toEqual([
      ['a', 'b'],
      false,
    ]);
  });

  it('not somebody whose address she had by mistake after she was added again', () => {
    const links = { c1: ['a'], c2: ['a', 'bea', 'b'], c3: ['bea'] };
    const customers = { b: 'c2', bea: 'c3' };
    const moved = { a: 'c2', bea: 'c2' };
    expect(find('c1', { links, customers, moved })).toEqual([['a', 'b'], false]);
  });

  it('also when she was added again at the later address, or came back to it', () => {
    const links = { c1: ['a'], c2: ['a', 'b'], c3: ['b'] };
    const moved = { a: 'c2' };
    const expected = [['a', 'b'], false];
    expect(find('c1', { links, customers: { b: 'c3' }, moved })).toEqual(expected);
    const came = { ...moved, b: 'c2' };
    expect(find('c1', { links, customers: { b: 'c2' }, moved: came })).toEqual(expected);
  });

  it.each([
    ['a link without a list', { links: { c1: 'a' } }, []],
    ['a strange ID, but still the others', { links: { c1: [5, 'a'] } }, ['a']],
    ['a strange code of who moved', { links: { c1: ['a', 'b'] }, moved: { a: 5 } }, ['a', 'b']],
  ])('there can be more with %s', (_name, records, ids) => {
    expect(find('c1', records)).toEqual([ids, true]);
  });
});
