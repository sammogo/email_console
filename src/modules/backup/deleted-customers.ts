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
 * backup, as when all data was lost and the owner added her customers again by hand. Then only an
 * address says who it was, so everybody who has one of the addresses of that code in the backup is
 * left out. But not when her own code belongs to a customer who is here. Then she has moved, and it
 * was somebody else who had her old address after her.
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
      data['customerId'],
      ...(links.get(idOf(path)) ?? []),
    ]),
  );
  const found = backup.customers.filter(
    ({ path, data }) => addresses.has(idOf(path)) && !here.has(data['linkCode']),
  );
  return new Set([
    ...[...backup.erasures, ...requests].map(({ path }) => idOf(path)),
    ...found.map(({ data }) => data['linkCode'] as string),
  ]);
}
