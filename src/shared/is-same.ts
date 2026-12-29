/**
 * Compares plain data by its content: texts, numbers, lists, bytes and objects. The order of the
 * fields does not matter, and a field that is undefined counts as missing.
 */
export function isSame(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false;
  const [first, second] = [a, b] as Record<string, unknown>[];
  const names = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...names].every((name) => isSame(first![name], second![name]));
}
