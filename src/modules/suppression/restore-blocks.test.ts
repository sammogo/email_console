import { describe, expect, it } from 'vitest';
import type { Entry } from './do-not-send.ts';
import {
  blocksToRestore,
  linksToRestore,
  restoreEntry,
  withLinks,
  type LinkRequest,
  type Protection,
} from './restore-blocks.ts';

const day = (date: number) => new Date(Date.UTC(2026, 0, date));
const NOW = day(20);

/** One side, written as short as possible. */
const side = ({
  customers = {},
  links = {},
  moved = {},
  requests = {},
  entries = {},
}: {
  customers?: Record<string, string[]>;
  links?: Record<string, string[]>;
  moved?: Record<string, string>;
  requests?: Record<string, LinkRequest>;
  entries?: Record<string, Entry>;
} = {}): Protection => ({
  customers: new Map(Object.entries(customers)),
  links: new Map(Object.entries(links)),
  moved: new Map(Object.entries(moved)),
  requests: new Map(Object.entries(requests)),
  entries: new Map(Object.entries(entries)),
});
const owner = (date: number) => ({ unsubscribedAt: day(date), unsubscribedVia: 'owner' });
const link = (date: number) => ({ unsubscribedAt: day(date), unsubscribedVia: 'link' });
const NOTHING = side();
const blocks = (backup: Protection, current: Protection) =>
  Object.fromEntries(blocksToRestore(backup, current, NOW).entries);
const people = (backup: Protection, current: Protection) =>
  Object.fromEntries(blocksToRestore(backup, current, NOW).people);
/** Ana at her first address, and at her second one. */
const ANA = side({ customers: { a: ['A'] }, links: { A: ['a'] } });
const ANA_MOVED = side({ customers: { b: ['A'] }, links: { A: ['a', 'b'] }, moved: { a: 'A' } });

describe('EC-035: one entry', () => {
  it.each<[string, Entry, object, Entry]>([
    ['AC-3: nothing now', undefined, owner(1), owner(1)],
    ['AC-2: the same reason now, with its own date', owner(5), link(1), owner(5)],
    [
      'AC-2: another reason now',
      { bouncedAt: day(5) },
      owner(1),
      { ...owner(1), bouncedAt: day(5) },
    ],
    [
      'an earlier bounce in the backup',
      { bouncedAt: day(5) },
      { bouncedAt: day(1) },
      { bouncedAt: day(1) },
    ],
    [
      'a later bounce in the backup',
      { bouncedAt: day(1) },
      { bouncedAt: day(5) },
      { bouncedAt: day(1) },
    ],
    [
      'a bounce only in the backup',
      owner(5),
      { bouncedAt: day(1) },
      { ...owner(5), bouncedAt: day(1) },
    ],
    ['a damaged entry, which blocks already', 'damaged', owner(1), 'damaged'],
  ])('keeps every reason: %s', (_name, current, restored, expected) => {
    expect(restoreEntry(current, restored)).toEqual(expected);
  });
});

describe('EC-035: the do-not-send list', () => {
  it('AC-3: blocks with the date from the backup', () => {
    const backup = side({ entries: { a: owner(3), b: { bouncedAt: day(4) } } });
    expect(blocks(backup, NOTHING)).toEqual({ a: owner(3), b: { bouncedAt: day(4) } });
  });

  it('AC-2: changes nothing for whoever is blocked only now', () => {
    const now = side({
      ...{ customers: { a: ['A'] }, links: { A: ['a'] } },
      entries: { a: owner(9) },
    });
    expect(blocks(ANA, now)).toEqual({});
    expect(people(ANA, now)).toEqual({});
  });

  it('skips an entry that is equal, and never changes a damaged one', () => {
    const backup = side({ entries: { a: owner(3), b: owner(3) } });
    expect(blocks(backup, side({ entries: { a: owner(3), b: 'damaged' } }))).toEqual({});
  });

  it('a date in the future counts as now', () => {
    const backup = side({
      entries: { a: owner(28), b: { bouncedAt: day(28) }, c: owner(20) },
      requests: { D: { at: day(28), applied: true } },
      links: { D: ['d'] },
    });
    expect(blocks(backup, NOTHING)).toEqual({
      ...{ a: owner(20), b: { bouncedAt: NOW }, c: owner(20), d: link(20) },
    });
  });
});

describe('EC-035: an address that only one side knows', () => {
  const blockedIn = (one: Protection, entries: Record<string, Entry>): Protection => ({
    ...one,
    entries: new Map(Object.entries(entries)),
  });

  it('she unsubscribed in the backup and has another address now', () => {
    const backup = blockedIn(ANA, { a: owner(3) });
    expect(blocks(backup, ANA_MOVED)).toEqual({ a: owner(3), b: owner(3) });
    expect(people(backup, ANA_MOVED)).toEqual({ A: owner(3) });
  });

  it('she unsubscribed now, and the backup brings back her other address', () => {
    expect(blocks(ANA_MOVED, blockedIn(ANA, { a: owner(9) }))).toEqual({ b: owner(9) });
    expect(blocks(ANA, blockedIn(ANA_MOVED, { b: owner(9) }))).toEqual({ a: owner(9) });
  });

  it('she was deleted on the side that blocks her', () => {
    const deleted = side({ links: { A: ['a'] }, entries: { a: owner(4) } });
    expect(blocks(ANA_MOVED, deleted)).toEqual({ b: owner(4) });
    expect(blocks(deleted, ANA_MOVED)).toEqual({ a: owner(4), b: owner(4) });
    // An earlier restore stopped after it saved the links.
    const again = { ...deleted, links: new Map([['A', ['a', 'b']]]) };
    expect(blocks(ANA_MOVED, again)).toEqual({ b: owner(4) });
  });

  it('the side that blocks her address does not know her at all', () => {
    const list = side({ entries: { a: owner(4) } });
    expect(blocks(ANA_MOVED, list)).toEqual({ b: owner(4) });
    expect(blocks(list, ANA_MOVED)).toEqual({ a: owner(4), b: owner(4) });
  });

  it('a bounce belongs to its address only', () => {
    const backup = blockedIn(ANA, { a: { bouncedAt: day(3) } });
    expect(blocks(backup, ANA_MOVED)).toEqual({ a: { bouncedAt: day(3) } });
    expect(people(backup, ANA_MOVED)).toEqual({});
  });

  it('a damaged entry counts as an unsubscribe', () => {
    expect(blocks(ANA_MOVED, blockedIn(ANA, { a: 'damaged' }))).toEqual({ b: owner(20) });
    expect(blocks(blockedIn(ANA, { a: 'damaged' }), NOTHING)).toEqual({ a: owner(20) });
  });

  it('an entry without a way counts as one of the owner', () => {
    const entry = { unsubscribedAt: day(3) };
    expect(blocks(ANA_MOVED, blockedIn(ANA, { a: entry }))).toEqual({ a: owner(3), b: owner(3) });
  });

  it('does not block somebody because another customer has her old address', () => {
    const both = side({
      customers: { b: ['A'], a: ['Q'] },
      links: { A: ['a', 'b'], Q: ['a'] },
      ...{ moved: { a: 'A' }, entries: { a: owner(3) } },
    });
    expect(blocks(both, both)).toEqual({});
    expect(blocks(both, NOTHING)).toEqual({ a: owner(3) });
  });

  it('uses the first date when there are several', () => {
    const backup = side({
      customers: { a: ['A'] },
      links: { A: ['a', 'b'] },
      requests: { A: { at: day(2), applied: true } },
      entries: { a: owner(5) },
    });
    expect(blocks(backup, NOTHING)).toEqual({ a: link(2), b: link(2) });
    expect(people(backup, NOTHING)).toEqual({ A: link(2) });
    const later = { ...backup, requests: new Map([['A', { at: day(7), applied: true }]]) };
    expect(blocks(later, NOTHING)).toEqual({ a: owner(5), b: owner(5) });
    expect(people(later, NOTHING)).toEqual({ A: owner(5) });
  });

  it('whoever becomes blocked by this is blocked with all her addresses, and so on', () => {
    const backup = side({
      customers: { x: ['C'], y: ['D'] },
      links: { A: ['p', 'x'], C: ['x', 'y'], D: ['y', 'z'] },
    });
    const now = side({ customers: { p: ['A'] }, links: { A: ['p'] }, entries: { p: owner(4) } });
    expect(blocks(backup, now)).toEqual({ x: owner(4), y: owner(4), z: owner(4) });
  });

  it('a customer who is there now keeps her link code, so that one counts', () => {
    const backup = side({ customers: { a: ['OLD'] }, links: { OLD: ['a', 'x'] } });
    const now = side({
      customers: { a: ['NEW'], p: ['P'] },
      links: { NEW: ['a', 'y'], P: ['p', 'a'] },
      entries: { p: owner(4) },
    });
    expect(blocks(backup, now)).toMatchObject({ a: owner(4), y: owner(4) });
  });

  it('knows both customers of a backup with the same address', () => {
    const backup = side({
      customers: { a: ['NEW', 'OLD'] },
      links: { OLD: ['a', 'x'], NEW: ['a', 'y'] },
    });
    const now = side({ requests: { OLD: { at: day(3), applied: true } } });
    // She comes back with the code NEW and is blocked, so its other address is blocked too.
    expect(blocks(backup, now)).toEqual({ a: link(3), x: link(3), y: link(3) });
    expect(blocks(backup, side({ entries: { a: owner(3) } }))).toEqual({
      ...{ x: owner(3), y: owner(3) },
    });
  });
});

describe('EC-035: requests from the links in emails', () => {
  const asked = (applied: boolean) => ({ A: { at: day(6), applied } });

  it.each([true, false])('blocks every address of both sides (applied: %s)', (applied) => {
    const requests = new Map(Object.entries(asked(applied)));
    const all = { a: link(6), b: link(6) };
    expect(blocks({ ...ANA, requests }, ANA_MOVED)).toEqual(all);
    expect(blocks(ANA_MOVED, { ...ANA, requests })).toEqual(all);
  });

  it('blocks nobody for a code that nobody has', () => {
    expect(blocks(side({ requests: asked(false) }), NOTHING)).toEqual({});
  });

  /** She was deleted, added again with the code B, and then got the address "b". */
  const again = side({
    customers: { b: ['B'] },
    links: { A: ['a'], B: ['a', 'b'] },
    moved: { a: 'B' },
  });

  it('follows her from an old link, as the cloud job does', () => {
    const old = side({ links: { A: ['a'] }, requests: asked(false) });
    expect(blocks(old, again)).toEqual({ a: link(6), b: link(6) });
    expect(blocks(again, old)).toEqual({ a: link(6), b: link(6) });
  });

  it('follows a move that only the backup knows and then one that is known only now', () => {
    const backup = side({ links: { A: ['a'], B: ['b'] }, moved: { a: 'B' } });
    const now = side({ links: { C: ['c'] }, moved: { b: 'C' }, requests: asked(false) });
    expect(blocks(backup, now)).toEqual({ a: link(6), b: link(6), c: link(6) });
  });

  it('a request that is still open blocks her under another code of the backup too', () => {
    const now = side({ customers: { a: ['A'] }, links: { A: ['a'] }, requests: asked(false) });
    const backup = side({ customers: { b: ['B'] }, links: { B: ['a', 'b'] } });
    expect(blocks(backup, now)).toEqual({ a: link(6), b: link(6) });
    expect(blocks(now, backup)).toEqual({ a: link(6), b: link(6) });
  });

  it('does not follow again where the cloud job already did', () => {
    const applied = { ...again, requests: new Map(Object.entries(asked(true))) };
    expect(blocks(applied, applied)).toEqual({ a: link(6) });
  });

  it('also follows a move while another customer has the address, unlike the cloud job', () => {
    const now = side({
      customers: { a: ['Q'], b: ['B'] },
      links: { A: ['a'], B: ['a', 'b'], Q: ['a'] },
      ...{ moved: { a: 'B' }, requests: asked(false) },
    });
    expect(blocks(NOTHING, now)).toEqual({ a: link(6), b: link(6) });
    expect(blocks(now, NOTHING)).toEqual({ a: link(6), b: link(6) });
  });
});

describe('EC-035: the links', () => {
  const missing = (backup: Protection, current: Protection) =>
    Object.fromEntries(linksToRestore(backup, current));

  it('adds only what is missing, and never loses an address', () => {
    const backup = side({ links: { A: ['a', 'b'], B: ['c'], C: ['d'] } });
    const now = side({ links: { A: ['b', 'x'], B: ['c', 'y'] } });
    expect(missing(backup, now)).toEqual({ A: ['a'], C: ['d'] });
    expect(Object.fromEntries(withLinks(now.links, linksToRestore(backup, now)))).toEqual({
      ...{ A: ['b', 'x', 'a'], B: ['c', 'y'], C: ['d'] },
    });
  });

  it('a customer in the backup always has her address in her link', () => {
    const backup = side({ customers: { a: ['NEW', 'OLD'], b: ['C'] }, links: { OLD: ['z'] } });
    expect(missing(backup, NOTHING)).toEqual({ OLD: ['z', 'a'], NEW: ['a'], C: ['b'] });
  });

  it('takes over the addresses of a move that the cloud job would not follow any more', () => {
    const backup = side({ links: { A: ['a'], B: ['a', 'c'] } });
    const now = side({ links: { B: ['a', 'b'] }, moved: { a: 'B' } });
    expect(missing(backup, now)).toEqual({ A: ['a', 'b', 'c'], B: ['c'] });
    // Also for an address that only the current link has.
    const known = side({ links: { A: ['x'], B: ['x', 'b'] }, moved: { x: 'B' } });
    expect(missing(side({ links: { A: ['a'] } }), known)).toEqual({ A: ['a', 'b'] });
  });

  it('does not follow a move while somebody has the address, or for a link that is complete', () => {
    const now = side({ customers: { a: ['Q'] }, links: { B: ['a', 'b'] }, moved: { a: 'B' } });
    expect(missing(side({ links: { A: ['a'] } }), now)).toEqual({ A: ['a'] });
    const complete = side({ links: { A: ['a'], B: ['a', 'b'] }, moved: { a: 'B' } });
    expect(missing(side({ links: { A: ['a'] } }), complete)).toEqual({});
  });
});
