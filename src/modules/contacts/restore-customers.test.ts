import { describe, expect, it } from 'vitest';
import { fakeCustomer } from '../../adapters/fakes/fake-records.ts';
import { customersToRestore, newestFirst, restoreCustomer } from './restore-customers.ts';

const IN_BACKUP = new Set(['loyal', 'summer']);
const restore = (saved: object, current?: object) =>
  restoreCustomer(
    fakeCustomer('ana', { ...saved }),
    current && fakeCustomer('ana', { ...current }),
    IN_BACKUP,
  );

describe('EC-035: one customer', () => {
  it('AC-1: comes back exactly as she was', () => {
    const all = { groupIds: ['loyal'], neutralGreeting: true };
    expect(restore(all)).toStrictEqual(fakeCustomer('ana', all));
  });

  it('gets the names in the backup, with texts for searching that belong to them', () => {
    const saved = { firstName: ' Zoë', lastName: 'ÉMILE', firstNameLower: 'x', lastNameLower: 'x' };
    const names = {
      ...{ firstName: ' Zoë', lastName: 'ÉMILE' },
      ...{ firstNameLower: 'zoë', lastNameLower: 'émile' },
    };
    expect(restore(saved)).toEqual(fakeCustomer('ana', names));
    expect(restore(saved, { firstName: 'Old' })).toEqual(fakeCustomer('ana', names));
  });

  it('keeps the link code and the date of whoever has the address now', () => {
    const now = { linkCode: 'b'.repeat(32), createdAt: new Date(9) };
    expect(restore({ firstName: 'Ann', firstNameLower: 'ann' }, now)).toEqual(
      fakeCustomer('ana', { ...now, firstName: 'Ann', firstNameLower: 'ann' }),
    );
  });

  it('gets the greeting in the backup', () => {
    expect(restore({ neutralGreeting: true }, {})).toHaveProperty('neutralGreeting', true);
    expect(restore({}, { neutralGreeting: true })).not.toHaveProperty('neutralGreeting');
  });

  it.each<[string, string[] | undefined, string[] | undefined, string[] | undefined]>([
    ['those in the backup', ['loyal'], ['summer'], ['loyal']],
    ['none when she was in none', undefined, ['summer'], []],
    ['also newer ones', ['loyal'], ['new', 'summer'], ['loyal', 'new']],
    ['the same in another order', ['loyal', 'summer'], ['summer', 'loyal'], ['summer', 'loyal']],
    ['still none', undefined, undefined, undefined],
    ['still an empty list', undefined, [], []],
  ])('has these groups: %s', (_name, saved, now, expected) => {
    const result = restore(saved ? { groupIds: saved } : {}, now ? { groupIds: now } : {});
    expect(result['groupIds']).toEqual(expected);
    expect('groupIds' in result).toBe(expected !== undefined);
  });
});

it('EC-035: takes the newer one of two customers with the same address', () => {
  const at = (path: string, time: unknown) => ({ path, data: { createdAt: time } });
  const old = at('a', new Date(1));
  const newer = at('a', new Date(3));
  const other = at('b', new Date(2));
  const damaged = at('c', 'May');
  expect(newestFirst([damaged, old, other, newer])).toEqual([newer, other, old, damaged]);
  expect(customersToRestore([old, other, newer])).toEqual([newer, other]);
  expect(customersToRestore([newer, old])).toEqual([newer]);
});
