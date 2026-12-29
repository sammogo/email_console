/**
 * Knows during a run whom the requests to unsubscribe concern that are not applied yet. Reading only
 * `unsubscribes/{her code}` is not enough, because she can use the link of an older email.
 */
import type { Clock } from '../../shared/clock.ts';
import type { JobDatabase, RecordQuery, StoredRecord } from './job-database.ts';
import { JobError } from './job-problem.ts';
import { addressesOf, withRecords } from './link-addresses.ts';

/** More at once only happens when hardly any request can be applied, or in a very slow run. */
export const MAX_OPEN = 100;
/**
 * A request has the time when Firestore received it, and can be found a little later. Firestore
 * gives up after a minute, so a search that goes back this far misses none.
 */
const OVERLAP = 60_000;

export class OpenRequests {
  readonly #database: JobDatabase;
  readonly #clock: Clock;
  /** The requests that were looked at already. */
  readonly #known = new Set<string>();
  readonly #concerned = new Set<string>();
  /** Every request before this time is known. Undefined before the first look. */
  #from: Date | undefined;

  constructor({ database, clock }: { database: JobDatabase; clock: Clock }) {
    this.#database = database;
    this.#clock = clock;
  }

  /**
   * Finds everybody whose request exists now. The first look finds all open requests. Later ones
   * search only for new ones, so that those which stay open are not paid for again with each email.
   * Returns false when there are too many to know them all. Then nobody may get an email.
   */
  look(): boolean {
    const startedAt = this.#clock.now().getTime();
    const condition = this.#from
      ? { field: 'at', from: this.#from }
      : { field: 'applied', is: false };
    const query: RecordQuery = { collection: 'unsubscribes', limit: MAX_OPEN, ...condition };
    const found = this.#database.find(query);
    if (found.length === MAX_OPEN) return false;
    // Whoever an applied request concerns is on the do-not-send list already.
    const added = found.filter(
      ({ path, data }) => !this.#known.has(path) && data['applied'] !== true,
    );
    const codes = added.map(({ path }) => path.split('/')[1]!);
    const ids = withRecords(
      (paths) => this.#read(paths),
      // When a link is damaged, nobody can know whom else it concerns. Stopping all emails would
      // last until somebody repairs it, so only those who are known get none.
      (get) => codes.flatMap((code) => [...addressesOf(code, get).ids]),
    );
    for (const id of ids) this.#concerned.add(id);
    for (const { path } of found) this.#known.add(path);
    this.#from = new Date(startedAt - OVERLAP);
    return true;
  }

  /** Whether one of the requests is for this address. */
  concerns(customerId: string): boolean {
    return this.#concerned.has(customerId);
  }

  /** A damaged record comes without data, so that it cannot hide the others. */
  #read(paths: string[]): (StoredRecord | undefined)[] {
    try {
      return this.#database.read(paths);
    } catch (error) {
      if (!(error instanceof JobError && error.problem === 'damaged-record')) throw error;
      if (paths.length === 1) return [{ path: paths[0]!, updateTime: '', data: {} }];
      return paths.flatMap((path) => this.#read([path]));
    }
  }
}
