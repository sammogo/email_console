/** Translates between plain values and the way Firestore writes them in its web requests. */
import type { Fields, FieldValue } from '../../modules/sending/job-database.ts';

/** A value with its kind, such as `{ integerValue: '3' }`. */
export type RestValue = Record<string, unknown>;
export type RestFields = Record<string, RestValue>;

export const toRestFields = (fields: Fields): RestFields =>
  Object.fromEntries(Object.entries(fields).map(([name, value]) => [name, toRest(value)]));

export function toRest(value: FieldValue): RestValue {
  if (value === null) return { nullValue: null };
  if (typeof value === 'boolean') return { booleanValue: value };
  if (typeof value === 'string') return { stringValue: value };
  if (typeof value === 'number') {
    // Neither of them can be written as JSON, so Firestore would get something else.
    if (!Number.isFinite(value)) throw new Error('This number cannot be saved.');
    return Number.isSafeInteger(value) ? { integerValue: `${value}` } : { doubleValue: value };
  }
  if (value instanceof Date) return { timestampValue: value.toISOString() };
  if (Array.isArray(value)) return { arrayValue: { values: value.map(toRest) } };
  return { mapValue: { fields: toRestFields(value) } };
}

/** Reads base64, which is how Firestore sends bytes. */
export type ReadBytes = (base64: string) => Uint8Array;

/** Firestore leaves out `fields` when there are none. */
export const fromRestFields = (
  fields: RestFields | undefined,
  readBytes: ReadBytes,
): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(fields ?? {}).map(([name, value]) => [name, fromRest(value, readBytes)]),
  );

export function fromRest(rest: RestValue, readBytes: ReadBytes): unknown {
  const [kind, value] = Object.entries(rest)[0]!;
  switch (kind) {
    case 'nullValue':
    case 'booleanValue':
    case 'stringValue':
      return value;
    case 'integerValue':
    case 'doubleValue':
      return Number(value);
    case 'timestampValue':
      // It can have nanoseconds, and a Date drops everything after the milliseconds.
      return new Date(value as string);
    case 'bytesValue':
      return readBytes(value as string);
    case 'arrayValue':
      return ((value as { values?: RestValue[] }).values ?? []).map((one) =>
        fromRest(one, readBytes),
      );
    case 'mapValue':
      return fromRestFields((value as { fields?: RestFields }).fields, readBytes);
    default:
      // The job must not continue with a value that it does not know.
      throw new Error('Unknown kind of value.');
  }
}
