/** Finds out whom a request to unsubscribe concerns. */
import type { StoredRecord } from './job-database.ts';

type Get = (path: string) => StoredRecord | undefined;

/**
 * Does work that needs records which are only known on the way. All that are missing are read in one
 * call, and then the work starts again from the beginning.
 */
export function withRecords<Result>(
  read: (paths: string[]) => (StoredRecord | undefined)[],
  work: (get: Get) => Result,
): Result {
  const records = new Map<string, StoredRecord | undefined>();
  for (;;) {
    const missing = new Set<string>();
    const result = work((path) => {
      if (!records.has(path)) missing.add(path);
      return records.get(path);
    });
    if (missing.size === 0) return result;
    const paths = [...missing];
    read(paths).forEach((record, index) => records.set(paths[index]!, record));
  }
}

/**
 * The IDs of all addresses that a request with this code blocks. "Damaged" means that there can be
 * more. A code that no customer has blocks nobody.
 *
 * Every address of the link itself counts, also when another customer has it by now: emails with
 * this link went there, so its reader can be the one who pressed "Unsubscribe".
 *
 * When she was deleted and added again, her old link does not have her later addresses, but
 * `movedAddresses` leads to her new link. It can also lead to somebody else who had the address by
 * mistake, so it counts only when she can be the one who moved: nobody has the address or her old
 * link now, and the move came after the last change of her old link.
 */
export function addressesOf(code: string, get: Get): { ids: Set<string>; isDamaged: boolean } {
  const codes = new Set([code]);
  const ids = new Set<string>();
  let isDamaged = false;
  // This also visits the codes that are added on the way.
  for (const one of codes) {
    const link = get(`unsubscribeLinks/${one}`);
    if (!link) continue;
    const { customerIds } = link.data;
    const saved: unknown[] = Array.isArray(customerIds) ? customerIds : [undefined];
    const known = saved.filter((id) => typeof id === 'string');
    if (known.length < saved.length) isDamaged = true;
    const customers = known.map((id) => get(`customers/${id}`));
    const isInUse = customers.some((customer) => customer?.data['linkCode'] === one);
    known.forEach((id, index) => {
      const customer = customers[index];
      const moved = get(`movedAddresses/${id}`);
      const next = moved?.data['linkCode'];
      // No email with the code of the request went to this address, and she left it to another one.
      const isLeft = customer && customer.data['linkCode'] !== one && next === one;
      if (isLeft && one !== code) return;
      ids.add(id);
      if (!moved || customer || isInUse) return;
      if (typeof next !== 'string') isDamaged = true;
      else if (isLater(moved.updateTime, link.updateTime)) codes.add(next);
    });
  }
  return { ids, isDamaged };
}

/** Compares more than milliseconds. Zeros at the end can be missing, so the "Z" must not count. */
const isLater = (time: string, than: string): boolean => time.slice(0, -1) > than.slice(0, -1);
