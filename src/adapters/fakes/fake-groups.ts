import {
  nameKey,
  type Group,
  type GroupStore,
  type RenameStatus,
} from '../../modules/groups/groups.ts';
import { fakeError } from './fake-error.ts';

/** Keeps groups in memory, counts reads, and can imitate a lost connection. */
export class FakeGroups implements GroupStore {
  offline = false;
  reads = 0;
  readonly #groups = new Map<string, Group>();

  async add(group: Group): Promise<boolean> {
    await this.#connect();
    if (this.#isTaken(group)) return false;
    this.#groups.set(group.id, group);
    return true;
  }

  async get(id: string): Promise<Group | undefined> {
    await this.#connect();
    this.reads += 1;
    return this.#groups.get(id);
  }

  async list(): Promise<Group[]> {
    await this.#connect();
    this.reads += this.#groups.size;
    return [...this.#groups.values()];
  }

  async rename(group: Group): Promise<RenameStatus> {
    await this.#connect();
    if (!this.#groups.has(group.id)) return 'missing';
    if (this.#isTaken(group)) return 'taken';
    this.#groups.set(group.id, group);
    return 'saved';
  }

  async remove(id: string): Promise<void> {
    await this.#connect();
    this.#groups.delete(id);
  }

  #isTaken({ id, name }: Group): boolean {
    return [...this.#groups.values()].some(
      (other) => other.id !== id && nameKey(other.name) === nameKey(name),
    );
  }

  #connect(): Promise<void> {
    return this.offline
      ? Promise.reject(fakeError('unavailable', 'No connection.'))
      : Promise.resolve();
  }
}
