/** Decides who of a backup was deleted on purpose. The plan and every later look use only this. */
import { idOf, type SavedRecord } from './backup.ts';
import type { RecordsByKind } from './read-backup.ts';

/** The requests to erase somebody whose link code the backup does not know at all. */
export function unknownRequests(backup: RecordsByKind, requests: SavedRecord[]): SavedRecord[] {
  const known = new Set<unknown>([
    ...[...backup.erasures, ...backup.unsubscribeLinks].map(({ path }) => idOf(path)),
    ...backup.customers.map(({ data }) => data['linkCode']),
  ]);
  return requests.filter(({ path }) => !known.has(idOf(path)));
}

/**
 * The link codes of everybody who was deleted on purpose. `requests` are those in the database, and
 * `links` the addresses of each link code there.
 *
 * A code that the backup knows says exactly who was deleted. An unknown code was made after the
 * backup, as when all data was lost and the owner added her customers again by hand. Then only the
 * addresses of that code say who it was. For each of them, she is the customer who has it in the
 * backup. When nobody has it there, she is whoever had it earlier, because the owner can use an old
 * list. That can be several, and nobody knows which of them it was. All of them are left out, because
 * a missing customer can be added again, but a deleted one must not get another email.
 *
 * Nobody is left out for an address while her own code belongs to a customer who is here. Then it was
 * somebody else who had that address after her.
 */
export function deletedCodes(
  backup: RecordsByKind,
  requests: SavedRecord[],
  links: ReadonlyMap<string, readonly string[]>,
  customersNow: SavedRecord[],
): Set<string> {
  const here = new Set(customersNow.map(({ data }) => data['linkCode']));
  const addresses = new Set(
    unknownRequests(backup, requests).flatMap(({ path, data }) => [
      data['customerId'] as string,
      ...(links.get(idOf(path)) ?? []),
    ]),
  );
  const codesAt = codesByAddress(backup);
  const found = [...addresses].flatMap((id) => codesAt(id)).filter((code) => !here.has(code));
  return new Set([...[...backup.erasures, ...requests].map(({ path }) => idOf(path)), ...found]);
}

/** Finds the customers of the backup who have an address, or else those who had it earlier. */
function codesByAddress(backup: RecordsByKind): (id: string) => string[] {
  const current = new Map<string, string[]>();
  const earlier = new Map<string, string[]>();
  const add = (codes: Map<string, string[]>, id: string, code: string) =>
    codes.set(id, [...(codes.get(id) ?? []), code]);
  for (const { path, data } of backup.customers)
    add(current, idOf(path), data['linkCode'] as string);
  const customers = new Set([...current.values()].flat());
  for (const { path, data } of backup.unsubscribeLinks) {
    const code = idOf(path);
    if (!customers.has(code)) continue;
    for (const id of data['customerIds'] as string[]) add(earlier, id, code);
  }
  return (id) => current.get(id) ?? earlier.get(id) ?? [];
}
