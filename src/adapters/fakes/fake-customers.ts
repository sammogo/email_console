import {
  GROUPS_PER_READ,
  searchText,
  type Customer,
  type CustomerStore,
  type EditedCustomer,
  type EditStatus,
  type InGroupStatus,
  type ManyInGroupStatus,
  type SearchField,
} from '../../modules/contacts/customers.ts';
import {
  decideImport,
  type ImportItem,
  type ImportResult,
  type ImportStore,
} from '../../modules/contacts/import-customers.ts';
import { carryOver, type CustomerKey, type Entry } from '../../modules/suppression/do-not-send.ts';
import { fakeError } from './fake-error.ts';
import { FakeGroups } from './fake-groups.ts';
import { FakeSuppressions } from './fake-suppressions.ts';

const newestFirst = (a: Customer, b: Customer) =>
  b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id);

/** Keeps customers in memory, counts reads, and can imitate a lost connection. */
export class FakeCustomers implements CustomerStore, ImportStore {
  offline = false;
  /** How many customers were read. Counting them all is not a read. */
  reads = 0;
  /**
   * How many records imports saved, with links and do-not-send entries, and how many customers
   * setManyInGroup() saved.
   */
  writes = 0;
  /** An import can save this many steps before the free limit is reached. */
  stepsUntilLimit = Infinity;
  /** The customer IDs behind each unsubscribe code. */
  readonly links = new Map<string, string[]>();
  /** The unsubscribe code of the customer who moved away from an ID. */
  readonly moved = new Map<string, string>();
  /** The requests to erase deleted customers, by unsubscribe code. */
  readonly erasures = new Map<string, { customerId: string; done: boolean }>();
  readonly #customers = new Map<string, Customer>();
  readonly #suppressions: FakeSuppressions;
  readonly #groups: FakeGroups;

  constructor(suppressions = new FakeSuppressions(), groups = new FakeGroups()) {
    this.#suppressions = suppressions;
    this.#groups = groups;
  }

  async add(customer: Customer): Promise<boolean> {
    await this.#connect();
    if (this.#customers.has(customer.id)) return this.#current(customer) !== undefined;
    this.#customers.set(customer.id, customer);
    this.links.set(customer.linkCode, [customer.id]);
    return true;
  }

  async saveImport(items: ImportItem[]): Promise<ImportResult[]> {
    await this.#connect();
    if (this.stepsUntilLimit === 0) throw fakeError('resource-exhausted', 'The limit is reached.');
    this.stepsUntilLimit -= 1;
    const { entries } = this.#suppressions;
    return items.map((item) => {
      const customer = this.#customers.get(item.id);
      const movedCode = customer ? undefined : this.moved.get(item.id);
      const ids = this.#idsOf(item.id, customer?.linkCode ?? movedCode);
      const { result, add, update, blocks } = decideImport(item, {
        customer,
        moved: movedCode !== undefined,
        entries: ids.map((id) => ({ id, entry: entries.get(id) })),
      });
      if (add) {
        this.#customers.set(item.id, add);
        this.links.set(add.linkCode, [item.id]);
        this.writes += 2;
      }
      if (update) {
        this.#customers.set(item.id, update);
        this.writes += 1;
      }
      for (const { id, entry } of blocks) entries.set(id, entry);
      this.writes += blocks.length;
      return result;
    });
  }

  async get(id: string): Promise<Customer | undefined> {
    await this.#connect();
    this.reads += 1;
    return this.#customers.get(id);
  }

  getMany(ids: string[]): Promise<Customer[]> {
    return this.#readAll(({ id }) => ids.includes(id));
  }

  listAll(): Promise<Customer[]> {
    return this.#readAll(() => true);
  }

  listInGroups(groupIds: string[]): Promise<Customer[]> {
    if (groupIds.length === 0 || groupIds.length > GROUPS_PER_READ) {
      return Promise.reject(fakeError('invalid-argument', 'Wrong number of groups.'));
    }
    return this.#readAll((customer) => groupIds.some((id) => customer.groupIds?.includes(id)));
  }

  /** Sorted by ID, as in the database. */
  async #readAll(matches: (customer: Customer) => boolean): Promise<Customer[]> {
    await this.#connect();
    const found = [...this.#customers.values()]
      .filter(matches)
      .sort((a, b) => a.id.localeCompare(b.id));
    this.reads += found.length;
    return found;
  }

  async count(): Promise<number> {
    await this.#connect();
    return this.#customers.size;
  }

  async list(limit: number, after?: Customer): Promise<Customer[]> {
    await this.#connect();
    const page = [...this.#customers.values()]
      .filter((customer) => !after || newestFirst(after, customer) < 0)
      .sort(newestFirst)
      .slice(0, limit);
    this.reads += page.length;
    return page;
  }

  async startingWith(field: SearchField, text: string, limit: number): Promise<Customer[]> {
    await this.#connect();
    const matches = [...this.#customers.values()]
      .filter((customer) => searchText(customer[field]).startsWith(text))
      .slice(0, limit);
    this.reads += matches.length;
    return matches;
  }

  async edit(before: Customer, after: EditedCustomer): Promise<EditStatus> {
    await this.#connect();
    const target = this.#customers.get(after.id);
    if (target) {
      if (target.linkCode !== before.linkCode) return 'exists';
      this.#customers.set(after.id, { ...target, ...after });
      return 'saved';
    }
    const old = this.#current(before);
    if (!old) return 'missing';
    const { entries } = this.#suppressions;
    const entry = carryOver(entries.get(before.id), entries.get(after.id));
    if (entry === 'damaged') return 'damaged-entry';
    if (entry) entries.set(after.id, entry);
    this.#customers.set(after.id, { ...old, ...after });
    this.#customers.delete(before.id);
    const ids = new Set(this.links.get(old.linkCode)).add(before.id).add(after.id);
    this.links.set(old.linkCode, [...ids]);
    this.moved.set(before.id, old.linkCode);
    return 'saved';
  }

  async remove(customer: CustomerKey): Promise<boolean> {
    await this.#connect();
    if (!this.#current(customer)) return false;
    this.#customers.delete(customer.id);
    this.erasures.set(customer.linkCode, { customerId: customer.id, done: false });
    return true;
  }

  async hasOpenErasures(): Promise<boolean> {
    await this.#connect();
    return [...this.erasures.values()].some(({ done }) => !done);
  }

  async withLinkCode(linkCode: string): Promise<Customer | undefined> {
    await this.#connect();
    return [...this.#customers.values()].find((customer) => customer.linkCode === linkCode);
  }

  async countInGroup(groupId: string): Promise<number> {
    await this.#connect();
    return this.#inGroup(groupId).length;
  }

  async listInGroup(groupId: string, limit: number, after?: Customer): Promise<Customer[]> {
    await this.#connect();
    const page = this.#inGroup(groupId)
      .filter(({ id }) => !after || id > after.id)
      .slice(0, limit);
    this.reads += page.length;
    return page;
  }

  async setInGroup(
    customer: CustomerKey,
    groupId: string,
    isMember: boolean,
  ): Promise<InGroupStatus> {
    await this.#connect();
    const current = this.#current(customer);
    if (!current) return 'changed-elsewhere';
    if (isMember && !(await this.#groups.get(groupId))) return 'group-missing';
    this.#setGroup(current, groupId, isMember);
    return 'saved';
  }

  async setManyInGroup(
    customers: CustomerKey[],
    groupId: string,
    isMember: boolean,
  ): Promise<ManyInGroupStatus[] | 'group-missing'> {
    await this.#connect();
    if (!(await this.#groups.get(groupId))) return 'group-missing';
    return customers.map((customer) => {
      const current = this.#current(customer);
      if (!current) return 'missing';
      if ((current.groupIds ?? []).includes(groupId) === isMember) return 'unchanged';
      this.#setGroup(current, groupId, isMember);
      this.writes += 1;
      return 'changed';
    });
  }

  async emptyGroup(groupId: string, limit: number): Promise<number> {
    const members = await this.listInGroup(groupId, limit);
    for (const customer of members) this.#setGroup(customer, groupId, false);
    return members.length;
  }

  /** Sorted by ID, as in the database. */
  #inGroup(groupId: string): Customer[] {
    return [...this.#customers.values()]
      .filter(({ groupIds }) => groupIds?.includes(groupId))
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  #setGroup(customer: Customer, groupId: string, isMember: boolean): void {
    const others = (customer.groupIds ?? []).filter((id) => id !== groupId);
    const groupIds = isMember ? [...others, groupId] : others;
    this.#customers.set(customer.id, { ...customer, groupIds });
  }

  async changeEntries(
    customer: CustomerKey,
    change: (entry: Entry) => Entry,
  ): Promise<Entry | 'changed-elsewhere'> {
    await this.#connect();
    if (!this.#current(customer)) return 'changed-elsewhere';
    const ids = this.#idsOf(customer.id, customer.linkCode);
    const changed = await Promise.all(ids.map((id) => this.#suppressions.update(id, change)));
    return changed[0];
  }

  /** This ID first, and then the others of the customer with this code. */
  #idsOf(id: string, linkCode = ''): string[] {
    return [...new Set([id, ...(this.links.get(linkCode) ?? [])])];
  }

  #current({ id, linkCode }: CustomerKey): Customer | undefined {
    const customer = this.#customers.get(id);
    return customer?.linkCode === linkCode ? customer : undefined;
  }

  #connect(): Promise<void> {
    return this.offline
      ? Promise.reject(fakeError('unavailable', 'No connection.'))
      : Promise.resolve();
  }
}
