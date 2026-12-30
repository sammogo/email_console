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
  readonly #records = new Map<string, StoredRecord>();
  /** Every path that was ever used, by collection. So a search does not go through all records. */
  readonly #paths = new Map<string, Set<string>>();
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
    this.#records.set(path, { path, updateTime, data: structuredClone(data) });
    const collection = collectionOf(path);
    this.#paths.set(collection, (this.#paths.get(collection) ?? new Set()).add(path));
  }

  /** Deletes a record without any checks, as the panel does. */
  remove(path: string): void {
    this.#records.delete(path);
  }

  /** What is saved now, or undefined. */
  data(path: string): Record<string, unknown> | undefined {
    return structuredClone(this.#records.get(path)?.data);
  }

  /** The data of all records in a collection, sorted by path. */
  list(collection: string): Record<string, unknown>[] {
    return this.#in(collection).map(({ data }) => structuredClone(data));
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
    const found = this.#in(query.collection).filter(fits).slice(0, query.limit);
    this.reads += Math.max(1, found.length);
    return structuredClone(found);
  }

  read(paths: string[]): (StoredRecord | undefined)[] {
    this.reads += paths.length;
    return paths.map((path) => structuredClone(this.#records.get(path)));
  }

  save(changes: RecordChange[], removed: string[] = []): SaveResult {
    const isAsRead = ({ path, updateTime }: RecordChange) =>
      this.#records.get(path)?.updateTime === updateTime;
    if (!changes.every(isAsRead)) return { status: 'changed' };
    for (const { path, data } of changes) this.put(path, { ...this.data(path), ...data });
    for (const path of removed) this.#records.delete(path);
    this.writes += changes.length + removed.length;
    const updateTimes = changes.map(({ path }) => this.#records.get(path)!.updateTime);
    return { status: 'saved', updateTimes };
  }

  #in(collection: string): StoredRecord[] {
    return [...(this.#paths.get(collection) ?? [])]
      .flatMap((path) => this.#records.get(path) ?? [])
      .sort((a, b) => (a.path < b.path ? -1 : 1));
  }
}

const collectionOf = (path: string): string => path.slice(0, path.lastIndexOf('/'));
