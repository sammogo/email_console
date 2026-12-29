/**
 * Puts the customers who pressed "Unsubscribe" in an email on the do-not-send list.
 *
 * A request is marked as applied only after a later look found no other address of hers. An address
 * that changes after the first save takes its block along, and one that changed before is found by
 * that look. So a run can stop at any place, and two runs can apply the same request.
 */
import type { Clock } from '../../shared/clock.ts';
import { readEntry, withUnsubscribe } from '../suppression/do-not-send.ts';
import type { JobDatabase, RecordChange, StoredRecord } from './job-database.ts';
import { JobError, type JobProblem } from './job-problem.ts';
import { SAVE_TRIES } from './save-outcome.ts';

/** One request changes about 2 records, and Firestore saves at most 500 in one step. */
const BATCH = 50;
/** Then sending starts. The check before each email also finds requests that are still open. */
const LONGEST = 2 * 60_000;
/** These can be the fault of one request, so the others are tried without it. */
const LOCAL_PROBLEMS: JobProblem[] = ['refused-request', 'damaged-record', 'result-not-saved'];

/** An address to block, with the time of the first request for it. */
interface Address {
  at: Date;
  /** Her do-not-send entry. Missing when there is none. */
  entry: StoredRecord | undefined;
}

/**
 * Applies the open requests. One that cannot be applied stays open, and its problem is thrown after
 * the others had their turn.
 */
export function applyRequests(database: JobDatabase, clock: Clock): void {
  const startedAt = clock.now().getTime();
  const isOver = () => clock.now().getTime() - startedAt >= LONGEST;
  /** They stay open, and get no second turn in this run. */
  const held = new Set<string>();
  let problem: JobError | undefined;

  const apply = (requests: StoredRecord[]): void => {
    if (requests.length === 0 || isOver()) return;
    try {
      applyTogether(database, requests);
    } catch (error) {
      if (!(error instanceof JobError && LOCAL_PROBLEMS.includes(error.problem))) throw error;
      if (requests.length === 1) {
        held.add(requests[0]!.path);
        problem ??= error;
        return;
      }
      const middle = Math.ceil(requests.length / 2);
      apply(requests.slice(0, middle));
      apply(requests.slice(middle));
    }
  };

  let isMore = true;
  while (isMore && !isOver()) {
    const limit = BATCH + held.size;
    const found = database.find({ collection: 'unsubscribes', field: 'applied', is: false, limit });
    apply(found.filter(({ path }) => !held.has(path)));
    // With so many problems, searching on would only use up the free reads of the day.
    isMore = found.length === limit && held.size < BATCH;
  }
  if (problem) throw problem;
}

/** Returns when all of these requests are marked as applied, by this run or another one. */
function applyTogether(database: JobDatabase, requests: StoredRecord[]): void {
  let open = requests;
  /** These were certainly blocked before the current look at the addresses. */
  const blocked = new Set<string>();
  for (let tries = 0; tries < SAVE_TRIES; tries++) {
    const addresses = findAddresses(database, open, blocked);
    if (addresses.size === 0) {
      const marks = open.map(({ path, updateTime }) => ({
        path,
        updateTime,
        data: { applied: true },
      }));
      if (database.save(marks).status === 'saved') return;
      open = stillOpen(database, open);
      if (open.length === 0) return;
      continue;
    }
    const changes = [...addresses].flatMap(blockingChange);
    if (changes.length === 0 || database.save(changes).status === 'saved') {
      for (const id of addresses.keys()) blocked.add(id);
    }
  }
  throw new JobError('result-not-saved');
}

/** Another run marked some of them. */
const stillOpen = (database: JobDatabase, requests: StoredRecord[]): StoredRecord[] =>
  database
    .read(requests.map(({ path }) => path))
    .flatMap((request) => (request?.data['applied'] === false ? [request] : []));

/** Nothing when she is blocked already. A bounce stays, and so does a damaged entry. */
function blockingChange([id, { at, entry }]: [string, Address]): RecordChange[] {
  const before = entry && readEntry(entry.data);
  if (withUnsubscribe(before, at, 'link') === before) return [];
  const data = { unsubscribedAt: at, unsubscribedVia: 'link' };
  return [{ path: `suppressions/${id}`, updateTime: entry?.updateTime, data }];
}

type Get = (path: string) => StoredRecord | undefined;

/** Every address of these customers that is not in `blocked` yet, by customer ID. */
function findAddresses(
  database: JobDatabase,
  requests: StoredRecord[],
  blocked: ReadonlySet<string>,
): Map<string, Address> {
  const inOrder = requests
    .map((request) => ({ code: request.path.split('/')[1]!, at: requestedAt(request) }))
    .sort((a, b) => a.at.getTime() - b.at.getTime());
  const records = new Map<string, StoredRecord | undefined>();
  // Each record can lead to others. All that are missing are read in one call, and then this starts
  // again from the beginning.
  for (;;) {
    const missing = new Set<string>();
    const get: Get = (path) => {
      if (!records.has(path)) missing.add(path);
      return records.get(path);
    };
    const addresses = new Map<string, Address>();
    for (const { code, at } of inOrder) {
      for (const id of customerIdsOf(code, get)) {
        if (blocked.has(id) || addresses.has(id)) continue;
        addresses.set(id, { at, entry: get(`suppressions/${id}`) });
      }
    }
    if (missing.size === 0) return addresses;
    const paths = [...missing];
    database.read(paths).forEach((record, index) => records.set(paths[index]!, record));
  }
}

/** In whole milliseconds. The rules do not allow another kind of time, but it must not stop her. */
const requestedAt = ({ data: { at }, updateTime }: StoredRecord): Date =>
  at instanceof Date ? at : new Date(updateTime);

/**
 * The IDs of all addresses behind a link. When she was deleted and added again, her old link does
 * not have her later addresses, but `movedAddresses` leads to her new link.
 */
function customerIdsOf(code: string, get: Get): Set<string> {
  const codes = new Set([code]);
  const ids = new Set<string>();
  // This also visits the codes that are added on the way.
  for (const one of codes) {
    for (const id of readIds(get(`unsubscribeLinks/${one}`))) {
      ids.add(id);
      const moved = get(`movedAddresses/${id}`);
      if (moved) codes.add(readText(moved.data['linkCode']));
    }
  }
  return ids;
}

/** A code that no customer has blocks nobody. */
function readIds(link: StoredRecord | undefined): string[] {
  if (!link) return [];
  const { customerIds } = link.data;
  if (!Array.isArray(customerIds)) throw new JobError('damaged-record');
  return customerIds.map(readText);
}

function readText(value: unknown): string {
  if (typeof value !== 'string') throw new JobError('damaged-record');
  return value;
}
