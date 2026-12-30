import type {
  PageQuery,
  RestoreStep,
  RestoreStore,
  SavedRecord,
} from '../../modules/backup/backup.ts';
import { fakeError } from './fake-error.ts';

/** Keeps the records of a database in memory, and can imitate a lost connection or other devices. */
export class FakeBackups implements RestoreStore {
  /** The data by path, such as "customers/{id}". */
  readonly records = new Map<string, Record<string, unknown>>();
  /** What was asked for, such as "count customers", "page customers" or "read settings/business". */
  readonly steps: string[] = [];
  /** How many records each page had. */
  readonly pages: { collection: string; size: number }[] = [];
  /** The paths that each change saved or removed. */
  readonly saved: string[][] = [];
  /** Called before each step. It can wait, or change records as another device does. */
  before: (step: string) => void | Promise<void> = () => {};
  /** Called after a change was saved. An error here means that only the answer was lost. */
  after: (paths: string[]) => void = () => {};
  /** The time of the database. */
  time = new Date('2026-01-06T09:00:00.000Z');
  /** The connection is lost after this many more steps. */
  stepsLeft = Infinity;
  problem = fakeError('unavailable', 'No connection.');

  async count(collection: string): Promise<number> {
    await this.#step(`count ${collection}`);
    return this.#in(collection).length;
  }

  async readPage({ collection, limit, orderBy, after }: PageQuery): Promise<SavedRecord[]> {
    await this.#step(`page ${collection}`);
    // A space comes before every character of a value or ID.
    const keyOf = ({ path, data }: SavedRecord) =>
      orderBy ? `${String(data[orderBy])} ${path}` : path;
    const start = after && keyOf(after);
    const page = this.#in(collection)
      // Firestore leaves out a record without the field that decides the order.
      .filter(({ data }) => !orderBy || data[orderBy] !== undefined)
      // Each key is made once, because tests read 40,000 records.
      .map((record) => ({ key: keyOf(record), record }))
      .filter(({ key }) => start === undefined || key > start)
      .sort((a, b) => (a.key < b.key ? -1 : 1))
      .slice(0, limit)
      .map(({ record }) => record);
    this.pages.push({ collection, size: page.length });
    return structuredClone(page);
  }

  async read(path: string): Promise<SavedRecord | undefined> {
    await this.#step(`read ${path}`);
    const data = this.records.get(path);
    return data && { path, data: structuredClone(data) };
  }

  async change<T>(work: (step: RestoreStep) => Promise<T>): Promise<T> {
    await this.#step('change');
    const changes = new Map<string, Record<string, unknown> | undefined>();
    const result = await work({
      read: (path) => {
        if (changes.size > 0) throw new Error('A step must read everything before it saves.');
        return Promise.resolve(structuredClone(this.records.get(path)));
      },
      save: (path, data) => void changes.set(path, structuredClone(data)),
      saveWithTime: (path, data, field) => void changes.set(path, { ...data, [field]: this.time }),
      remove: (path) => void changes.set(path, undefined),
    });
    if (changes.size > 500) throw new Error('Firestore saves at most 500 records in one step.');
    for (const [path, data] of changes) {
      if (data) this.records.set(path, data);
      else this.records.delete(path);
    }
    if (changes.size > 0) this.saved.push([...changes.keys()]);
    this.after([...changes.keys()]);
    return result;
  }

  #in(collection: string): SavedRecord[] {
    return [...this.records]
      .filter(([path]) => path.slice(0, path.lastIndexOf('/')) === collection)
      .map(([path, data]) => ({ path, data }));
  }

  async #step(step: string): Promise<void> {
    this.steps.push(step);
    await this.before(step);
    if (this.stepsLeft <= 0) throw this.problem;
    this.stepsLeft -= 1;
  }
}
