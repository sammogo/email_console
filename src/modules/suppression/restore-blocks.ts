/**
 * Decides who must be blocked after a backup is restored. A mistake here emails somebody who asked
 * for no more emails, so when it is not clear whom a block concerns, it blocks.
 *
 * The backup and the current database are two sides. Each of them can know addresses, customers and
 * requests that the other one does not know.
 */
import { isSame } from '../../shared/is-same.ts';
import type { StoredRecord } from '../sending/job-database.ts';
import { addressesOf } from '../sending/link-addresses.ts';
import { carryOver, type Entry, type Suppression } from './do-not-send.ts';

/** What one side knows about who may not get emails. */
export interface Protection {
  /** The link codes of the customer with this ID. A backup can hold two customers with one ID. */
  customers: ReadonlyMap<string, readonly string[]>;
  /** The IDs of all addresses that belong to a link code. */
  links: ReadonlyMap<string, readonly string[]>;
  /** The link code of the customer who left the address with this ID. */
  moved: ReadonlyMap<string, string>;
  /** The requests from the links in emails, by link code. */
  requests: ReadonlyMap<string, LinkRequest>;
  /** The do-not-send list, by customer ID. */
  entries: ReadonlyMap<string, Entry>;
}

export interface LinkRequest {
  at: Date;
  /** The cloud job has blocked every address that this side knew. */
  applied: boolean;
}

type Unsubscribe = Required<Pick<Suppression, 'unsubscribedAt' | 'unsubscribedVia'>>;

export interface RestoredBlocks {
  /** The complete entry for everybody whose entry must change. */
  entries: Map<string, Suppression>;
  /**
   * The unsubscribed customers among them, by link code. Read each of these links once more after the
   * entries are saved, because an address can change until then.
   */
  people: Map<string, Suppression>;
}

const union = (...lists: (readonly string[] | undefined)[]): string[] => [
  ...new Set(lists.flatMap((list) => list ?? [])),
];

/**
 * The addresses that must be added to each link, so that it blocks them all. A link never loses one.
 *
 * The cloud job also follows `movedAddresses` from an old link, but only when the move was saved after
 * the link. For a link that is saved now, that is wrong about the moves that are already here. So the
 * addresses that they lead to become a part of the link itself.
 */
export function linksToRestore(backup: Protection, current: Protection): Map<string, string[]> {
  const wanted = new Map(backup.links);
  for (const [id, codes] of backup.customers) {
    for (const code of codes) wanted.set(code, union(wanted.get(code), [id]));
  }
  const missing = new Map<string, string[]>();
  for (const [code, ids] of wanted) {
    const saved = new Set(current.links.get(code));
    if (ids.every((id) => saved.has(id))) continue;
    const later = union([...saved], ids).flatMap((id) => {
      const next = current.moved.get(id);
      // Somebody has this address now, so nobody follows the one who left it.
      if (next === undefined || current.customers.has(id)) return [];
      return union(current.links.get(next), backup.links.get(next));
    });
    missing.set(
      code,
      union(ids, later).filter((id) => !saved.has(id)),
    );
  }
  return missing;
}

/** The links as they are when the missing addresses are saved. */
export const withLinks = (
  links: Protection['links'],
  missing: ReadonlyMap<string, readonly string[]>,
): Protection['links'] =>
  new Map([
    ...links,
    ...[...missing].map(([code, ids]) => [code, union(links.get(code), ids)] as const),
  ]);

/**
 * Adds the reasons of a restored entry to the current one. A current unsubscribe keeps its date, as
 * everywhere else, and the first bounce counts. A damaged entry already blocks her, and stays.
 */
export function restoreEntry(current: Entry, restored: Suppression): Entry {
  const both = carryOver(restored, current);
  if (both === undefined || both === 'damaged') return both;
  const { bouncedAt } = restored;
  const isEarlier = bouncedAt && both.bouncedAt && bouncedAt < both.bouncedAt;
  return isEarlier ? { ...both, bouncedAt } : both;
}

/** Expects links with an address for every customer, as the app saves them. */
export function blocksToRestore(
  backup: Protection,
  current: Protection,
  now: Date,
): RestoredBlocks {
  return new Blocking(backup, current, now).run();
}

const earliest = (all: (Unsubscribe | undefined)[]): Unsubscribe | undefined =>
  all
    .filter((one) => one !== undefined)
    .sort((a, b) => a.unsubscribedAt.getTime() - b.unsubscribedAt.getTime())[0];

class Blocking {
  readonly #backup: Protection;
  readonly #current: Protection;
  readonly #now: Date;
  /** Every address that both sides together know of a link code. */
  readonly #addresses = new Map<string, string[]>();
  /** Every unsubscribe that concerns an address. */
  readonly #found = new Map<string, Unsubscribe[]>();
  readonly #people = new Map<string, Unsubscribe>();

  constructor(backup: Protection, current: Protection, now: Date) {
    this.#backup = backup;
    this.#current = current;
    this.#now = now;
    for (const { links, customers } of [backup, current]) {
      for (const [code, ids] of links) this.#know(code, ids);
      for (const [id, codes] of customers) for (const code of codes) this.#know(code, [id]);
    }
  }

  #know(code: string, ids: readonly string[]): void {
    this.#addresses.set(code, union(this.#addresses.get(code), ids));
  }

  run(): RestoredBlocks {
    const [backup, current, result] = [this.#backup, this.#current, this.#result()];
    for (const one of [backup, current]) {
      const side = this.#applyRequests(one, [backup, current, result]);
      for (const [code, ids] of this.#addresses) this.#blockPerson(side, code, ids);
    }
    // A block of one person can be at an address of another one, and then it blocks her too.
    let entries = this.#entries();
    let found: number;
    do {
      found = this.#found.size;
      const side = { ...result, entries: new Map([...current.entries, ...entries]) };
      for (const [code, ids] of this.#addresses) this.#blockPerson(side, code, ids);
      entries = this.#entries();
    } while (this.#found.size > found);

    const people = [...this.#people].filter(([code]) =>
      this.#addresses.get(code)?.some((id) => entries.has(id)),
    );
    return { entries, people: new Map(people) };
  }

  /** The database after the restore. A customer who is there now keeps her link code. */
  #result(): Protection {
    const [backup, current] = [this.#backup, this.#current];
    return {
      ...current,
      customers: new Map([...backup.customers, ...current.customers]),
      moved: new Map([...backup.moved, ...current.moved]),
    };
  }

  /** Every entry that must change. */
  #entries(): Map<string, Suppression> {
    const entries = new Map<string, Suppression>();
    for (const id of union([...this.#backup.entries.keys()], [...this.#found.keys()])) {
      const saved = this.#current.entries.get(id);
      const restored = restoreEntry(saved, this.#toEntry(id));
      if (restored && restored !== 'damaged' && !isSame(restored, saved)) entries.set(id, restored);
    }
    return entries;
  }

  /** The reasons in the backup, together with those that were found. */
  #toEntry(id: string): Suppression {
    const entry = this.#backup.entries.get(id);
    const bouncedAt = entry === 'damaged' ? undefined : entry?.bouncedAt;
    return {
      ...earliest([this.#unsubscribeIn(this.#backup, id), ...(this.#found.get(id) ?? [])]),
      ...(bouncedAt && { bouncedAt: this.#honest(bouncedAt) }),
    };
  }

  /** Nothing can have happened later than now. */
  #honest = (date: Date): Date => (date > this.#now ? this.#now : date);

  /** The reasons in a damaged entry are not certain, so it counts as an unsubscribe. */
  #unsubscribeIn({ entries }: Protection, id: string): Unsubscribe | undefined {
    const entry = entries.get(id);
    if (entry === 'damaged') return { unsubscribedAt: this.#now, unsubscribedVia: 'owner' };
    if (!entry?.unsubscribedAt) return undefined;
    const { unsubscribedAt, unsubscribedVia = 'owner' } = entry;
    return { unsubscribedAt: this.#honest(unsubscribedAt), unsubscribedVia };
  }

  /**
   * Returns this side with the entries that its requests lead to. A request in the backup cannot be
   * saved as a request again, so it counts here, whether it was applied or not. A side that did not
   * apply it has not followed her old addresses yet.
   */
  #applyRequests(one: Protection, sides: Protection[]): Protection {
    const entries = new Map(one.entries);
    for (const [code, { at }] of one.requests) {
      const reason = { unsubscribedAt: this.#honest(at), unsubscribedVia: 'link' };
      this.#blockAll(code, reason);
      const ids = new Set(this.#addresses.get(code));
      for (const side of sides) {
        if (side.requests.get(code)?.applied) continue;
        for (const id of addressesOf(code, (path) => this.#record(side, path)).ids) ids.add(id);
      }
      for (const id of ids) {
        this.#block(id, reason);
        entries.set(id, restoreEntry(entries.get(id), reason));
      }
    }
    return { ...one, entries };
  }

  /**
   * Whoever unsubscribed on this side also gets no email at an address that only the other side
   * knows. When she is no customer here, a block of any of her addresses can be hers.
   */
  #blockPerson(side: Protection, code: string, ids: string[]): void {
    const own = ids.filter((id) => side.customers.get(id)?.includes(code));
    const possible = own.length > 0 ? own : ids;
    const reason = earliest(possible.map((id) => this.#unsubscribeIn(side, id)));
    if (reason) this.#blockAll(code, reason);
  }

  #blockAll(code: string, reason: Unsubscribe): void {
    this.#people.set(code, earliest([this.#people.get(code), reason])!);
    for (const id of this.#addresses.get(code) ?? []) this.#block(id, reason);
  }

  #block(id: string, reason: Unsubscribe): void {
    this.#found.set(id, [...(this.#found.get(id) ?? []), reason]);
  }

  /**
   * What addressesOf() reads. A link has the addresses of both sides. Nobody knows here when a move
   * was saved, so each counts as later than the link. The cloud job does not follow a move while
   * somebody has the old address, but here no address looks as if it is in use, because the backup
   * can bring back the one who left it. Both can only block more.
   */
  #record(side: Protection, path: string): StoredRecord | undefined {
    const [collection, id] = path.split('/') as [string, string];
    if (collection === 'customers') return undefined;
    if (collection === 'unsubscribeLinks') {
      const customerIds = this.#addresses.get(id);
      return customerIds && { path, updateTime: '1Z', data: { customerIds } };
    }
    const linkCode = side.moved.get(id);
    return linkCode === undefined ? undefined : { path, updateTime: '2Z', data: { linkCode } };
  }
}
