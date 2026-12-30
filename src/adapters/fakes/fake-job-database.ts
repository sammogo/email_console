import type {
  JobDatabase,
  RecordChange,
  RecordQuery,
  SaveResult,
  StoredRecord,
} from '../../modules/sending/job-database.ts';
import type { Clock } from '../../shared/clock.ts';

export interface DatabaseStep {
  kind: 'find' | 'read' | 'save';
  /** The records of the step, or the collection that is searched. */
  paths: string[];
  /** Empty unless the step saves. */
  changes: RecordChange[];
}

/**
 * Called right before and after each step. An error before it means that nothing was done, and one
 * after it that only the answer was lost. Another run can also do its work here.
 */
export type WatchSteps = (step: DatabaseStep, moment: 'before' | 'after') => void;

/** Keeps records in memory, with the same checks on the update time as Firestore. */
export class FakeJobDatabase implements JobDatabase {
  /** As Firestore counts them: a search that finds nothing is one read, and deleting is a write. */
  reads = 0;
  writes = 0;
  /** The records of each collection by path. So a search does not go through all other records. */
  readonly #collections = new Map<string, Map<string, StoredRecord>>();
  readonly #clock: Clock;
  #changes = 0;

  constructor(clock: Clock) {
    this.#clock = clock;
  }

  /** Saves a record without any checks, as a test needs it. */
  put(path: string, data: Record<string, unknown>): void {
    this.#changes += 1;
    // More precise than a Date, so that two changes in the same millisecond are different.
    const updateTime = this.#clock
      .now()
      .toISOString()
      .replace('Z', `${`${this.#changes}`.padStart(6, '0')}Z`);
    const collection = collectionOf(path);
    const records = this.#collections.get(collection) ?? new Map<string, StoredRecord>();
    records.set(path, { path, updateTime, data: copy(data) });
    this.#collections.set(collection, records);
  }

  /** Deletes a record without any checks, as the panel does. */
  remove(path: string): void {
    this.#collections.get(collectionOf(path))?.delete(path);
  }

  /** What is saved now, or undefined. */
  data(path: string): Record<string, unknown> | undefined {
    return copy(this.#get(path)?.data);
  }

  /** The data of all records in a collection, sorted by path. */
  list(collection: string): Record<string, unknown>[] {
    return this.#in(collection, () => true).map(({ data }) => copy(data));
  }

  /** The same database for one run, whose steps can be watched and stopped. */
  connect(watch: WatchSteps): JobDatabase {
    const watched = <T>(step: DatabaseStep, work: () => T): T => {
      watch(step, 'before');
      const result = work();
      watch(step, 'after');
      return result;
    };
    return {
      find: (query) =>
        watched({ kind: 'find', paths: [query.collection], changes: [] }, () => this.find(query)),
      read: (paths) => watched({ kind: 'read', paths, changes: [] }, () => this.read(paths)),
      save: (changes, removed = []) => {
        const paths = [...changes.map(({ path }) => path), ...removed];
        return watched({ kind: 'save', paths, changes }, () => this.save(changes, removed));
      },
    };
  }

  find(query: RecordQuery): StoredRecord[] {
    const fits = ({ path, data }: StoredRecord) => {
      if ('from' in query) {
        const value = data[query.field];
        return value instanceof Date && value >= query.from;
      }
      return (
        path > (query.after ?? '') && (query.field === undefined || data[query.field] === query.is)
      );
    };
    const found = this.#in(query.collection, fits).slice(0, query.limit);
    this.reads += Math.max(1, found.length);
    return copy(found);
  }

  read(paths: string[]): (StoredRecord | undefined)[] {
    this.reads += paths.length;
    return paths.map((path) => copy(this.#get(path)));
  }

  save(changes: RecordChange[], removed: string[] = []): SaveResult {
    const isAsRead = ({ path, updateTime }: RecordChange) =>
      this.#get(path)?.updateTime === updateTime;
    if (!changes.every(isAsRead)) return { status: 'changed' };
    // put() makes the only copy that is needed.
    for (const { path, data } of changes) this.put(path, { ...this.#get(path)?.data, ...data });
    for (const path of removed) this.remove(path);
    this.writes += changes.length + removed.length;
    const updateTimes = changes.map(({ path }) => this.#get(path)!.updateTime);
    return { status: 'saved', updateTimes };
  }

  #get(path: string): StoredRecord | undefined {
    return this.#collections.get(collectionOf(path))?.get(path);
  }

  /** The records of a collection that fit, sorted by path. */
  #in(collection: string, fits: (record: StoredRecord) => boolean): StoredRecord[] {
    const found: StoredRecord[] = [];
    // Without a list of all records, because a test can search thousands of times.
    for (const record of this.#collections.get(collection)?.values() ?? []) {
      if (fits(record)) found.push(record);
    }
    return found.sort((a, b) => (a.path < b.path ? -1 : 1));
  }
}

/**
 * The same as structuredClone(), which takes most of the time of a long test when it copies lists of
 * dates. It still copies everything that is not a simple value, a date, a list or a plain object.
 */
function copy<T>(value: T): T {
  if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return value;
  if (Array.isArray(value)) return value.map(copy) as T;
  const kind: unknown = Object.getPrototypeOf(value);
  if (kind === Date.prototype) return new Date((value as unknown as Date).getTime()) as T;
  if (kind !== Object.prototype) return structuredClone(value);
  const result: Record<string, unknown> = {};
  for (const [name, one] of Object.entries(value)) result[name] = copy(one);
  return result as T;
}

const collectionOf = (path: string): string => path.slice(0, path.lastIndexOf('/'));
