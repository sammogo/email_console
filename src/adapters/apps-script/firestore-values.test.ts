import { describe, expect, it } from 'vitest';
import type { FieldValue } from '../../modules/sending/job-database.ts';
import {
  fromRest,
  fromRestFields,
  toRest,
  toRestFields,
  type RestValue,
} from './firestore-values.ts';

describe('values of Firestore', () => {
  it.each<[string, FieldValue, RestValue]>([
    ['nothing', null, { nullValue: null }],
    ['no', false, { booleanValue: false }],
    ['a text', '12', { stringValue: '12' }],
    ['an empty text', '', { stringValue: '' }],
    ['a whole number', 1400, { integerValue: '1400' }],
    ['a negative number', -3, { integerValue: '-3' }],
    ['a broken number', 0.5, { doubleValue: 0.5 }],
    ['a very large number', 1e21, { doubleValue: 1e21 }],
    [
      'a time',
      new Date('2026-01-05T09:00:00.123Z'),
      { timestampValue: '2026-01-05T09:00:00.123Z' },
    ],
    [
      'a list',
      ['a', 1, [true]],
      {
        arrayValue: {
          values: [
            { stringValue: 'a' },
            { integerValue: '1' },
            { arrayValue: { values: [{ booleanValue: true }] } },
          ],
        },
      },
    ],
    ['an empty list', [], { arrayValue: { values: [] } }],
    [
      'fields in fields',
      { counts: { sent: 1, empty: {} } },
      {
        mapValue: {
          fields: {
            counts: {
              mapValue: {
                fields: { sent: { integerValue: '1' }, empty: { mapValue: { fields: {} } } },
              },
            },
          },
        },
      },
    ],
  ])('EC-026: translates %s in both directions', (_name, value, rest) => {
    expect(toRest(value)).toEqual(rest);
    expect(fromRest(rest)).toEqual(value);
  });

  it('EC-026: reads what Firestore leaves out when it is empty', () => {
    expect(fromRest({ arrayValue: {} })).toEqual([]);
    expect(fromRest({ mapValue: {} })).toEqual({});
    expect(fromRestFields()).toEqual({});
  });

  it('EC-026: reads a time with nanoseconds', () => {
    expect(fromRest({ timestampValue: '2026-01-05T09:00:00.123999999Z' })).toEqual(
      new Date('2026-01-05T09:00:00.123Z'),
    );
    expect(fromRest({ timestampValue: '2026-01-05T09:00:00Z' })).toEqual(
      new Date('2026-01-05T09:00:00.000Z'),
    );
  });

  it('EC-026: translates all fields of a record', () => {
    const rest = { a: { integerValue: '1' }, b: { stringValue: 'x' } };
    expect(toRestFields({ a: 1, b: 'x' })).toEqual(rest);
    expect(fromRestFields(rest)).toEqual({ a: 1, b: 'x' });
  });

  it.each([NaN, Infinity])('EC-026: does not save %s', (value) => {
    expect(() => toRest(value)).toThrow('This number cannot be saved.');
  });

  it('EC-026: refuses an unknown kind of value', () => {
    expect(() => fromRest({ bytesValue: 'AAAA' })).toThrow('Unknown kind of value.');
  });
});
