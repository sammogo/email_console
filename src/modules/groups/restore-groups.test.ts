import { describe, expect, it } from 'vitest';
import type { Group } from './groups.ts';
import { countGroupWrites, groupsToRestore, numberedName } from './restore-groups.ts';

const groups = (names: Record<string, string>): Group[] =>
  Object.entries(names).map(([id, name]) => ({ id, name }));
const plan = (backup: Record<string, string>, current: Record<string, string> = {}) =>
  groupsToRestore(groups(backup), groups(current));

it.each([
  ['a new group', undefined, 2],
  ['another name', 'Best', 3],
  ['only other capitals', 'LOYAL', 1],
])('EC-035: counts what it saves for %s', (_name, current, expected) => {
  expect(countGroupWrites('Loyal', current)).toBe(expected);
});

describe('EC-035: groups', () => {
  it('AC-1: come back with their names', () => {
    expect(plan({ a: 'Loyal', b: 'Summer' })).toEqual({
      changes: [
        { id: 'a', name: 'Loyal', isNew: true },
        { id: 'b', name: 'Summer', isNew: true },
      ],
      kept: [],
    });
  });

  it('get their name in the backup, and stay when it is equal', () => {
    expect(plan({ a: 'Loyal', b: 'Summer' }, { a: 'loyal', b: 'Summer', c: 'New' })).toEqual({
      changes: [{ id: 'a', name: 'Loyal', isNew: false }],
      kept: [],
    });
  });

  it('come back with a number when another group uses the name', () => {
    const current = { x: 'LOYAL', y: 'Loyal (2)' };
    expect(plan({ a: 'Loyal' }, current)).toEqual({
      changes: [{ id: 'a', name: 'Loyal (3)', isNew: true }],
      kept: [],
    });
    // The same file again changes nothing.
    expect(plan({ a: 'Loyal' }, { ...current, a: 'Loyal (3)' })).toEqual({
      changes: [],
      kept: [{ id: 'a', name: 'Loyal (3)' }],
    });
  });

  it('keep their name when another group uses the one in the backup', () => {
    expect(plan({ a: 'A', b: 'B' }, { a: 'B', b: 'A' })).toEqual({
      changes: [],
      kept: [
        { id: 'a', name: 'B' },
        { id: 'b', name: 'A' },
      ],
    });
  });

  it('wait until another group has given their name back', () => {
    expect(plan({ a: 'A', b: 'B', c: 'C' }, { b: 'A', c: 'B' })).toEqual({
      changes: [
        { id: 'c', name: 'C', isNew: false },
        { id: 'b', name: 'B', isNew: false },
        { id: 'a', name: 'A', isNew: true },
      ],
      kept: [],
    });
  });

  it('two groups of a changed file never get the same name', () => {
    expect(plan({ a: 'A', b: 'a' }).changes.map(({ name }) => name)).toEqual(['A', 'a (2)']);
  });
});

it.each([
  ['Loyal', 1, 'Loyal'],
  ['Loyal', 2, 'Loyal (2)'],
  ['a'.repeat(60), 12, `${'a'.repeat(55)} (12)`],
  // The space before the ending, and half of an emoji.
  [`${'a'.repeat(55)} bbbb`, 2, `${'a'.repeat(55)} (2)`],
  [`${'a'.repeat(55)}🌷bbb`, 2, `${'a'.repeat(55)} (2)`],
])('EC-035: numbers the name %s', (name, number, expected) => {
  expect(numberedName(name, number)).toBe(expected);
});
