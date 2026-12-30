import type { BackupStore, PageQuery, SavedRecord } from '../../modules/backup/backup.ts';
import { fakeError } from './fake-error.ts';

/** Keeps the records of a database in memory, and can imitate a lost connection or other devices. */
export class FakeBackups implements BackupStore {
  /** The data by path, such as "customers/{id}". */
  readonly records = new Map<string, Record<string, unknown>>();
  /** What was asked for, such as "count customers", "page customers" or "read settings/business". */
  readonly steps: string[] = [];
  /** How many records each page had. */
  readonly pages: { collection: string; size: number }[] = [];
  /** Called before each step. It can wait, or change records as another device does. */
  before: (step: string) => void | Promise<void> = () => {};
  /** The connection is lost after this many more steps. */
  stepsLeft = Infinity;
  problem = fakeError('unavailable', 'No connection.');

  async count(collection: string): Promise<number> {
    await this.#step(`count ${collection}`);
    return this.#in(collection).length;
  }

  async readPage({ collection, limit, orderBy, after }: PageQuery): Promise<SavedRecord[]> {
    await this.#step(`page ${collection}`);
    const keyOf = ({ path, data }: SavedRecord) => (orderBy ? String(data[orderBy]) : path);
    const page = this.#in(collection)
      // Firestore leaves out a record without the field that decides the order.
      .filter(({ data }) => !orderBy || data[orderBy] !== undefined)
      .filter((record) => !after || keyOf(record) > keyOf(after))
      .sort((a, b) => (keyOf(a) < keyOf(b) ? -1 : 1))
      .slice(0, limit);
    this.pages.push({ collection, size: page.length });
    return structuredClone(page);
  }

  async read(path: string): Promise<SavedRecord | undefined> {
    await this.#step(`read ${path}`);
    const data = this.records.get(path);
    return data && { path, data: structuredClone(data) };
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
