import {
  searchText,
  type Customer,
  type CustomerStore,
  type EditedCustomer,
  type EditStatus,
  type InGroupStatus,
  type SearchField,
} from '../../modules/contacts/customers.ts';
import { carryOver, type CustomerKey, type Entry } from '../../modules/suppression/do-not-send.ts';
import { fakeError } from './fake-error.ts';
import { FakeGroups } from './fake-groups.ts';
import { FakeSuppressions } from './fake-suppressions.ts';

const newestFirst = (a: Customer, b: Customer) =>
  b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id);

/** Keeps customers in memory, counts reads, and can imitate a lost connection. */
export class FakeCustomers implements CustomerStore {
  offline = false;
  /** How many customers were read. Counting them all is not a read. */
  reads = 0;
  /** The customer IDs behind each unsubscribe code. */
  readonly links = new Map<string, string[]>();
  readonly #customers = new Map<string, Customer>();
  readonly #suppressions: FakeSuppressions;
  readonly #groups: FakeGroups;

  constructor(suppressions = new FakeSuppressions(), groups = new FakeGroups()) {
    this.#suppressions = suppressions;
    this.#groups = groups;
  }

  async add(customer: Customer): Promise<boolean> {
    await this.#connect();
    if (this.#customers.has(customer.id)) return false;
    this.#customers.set(customer.id, customer);
    this.links.set(customer.linkCode, [customer.id]);
    return true;
  }

  async get(id: string): Promise<Customer | undefined> {
    await this.#connect();
    this.reads += 1;
    return this.#customers.get(id);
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
    return 'saved';
  }

  async remove(customer: CustomerKey): Promise<boolean> {
    await this.#connect();
    return this.#current(customer) !== undefined && this.#customers.delete(customer.id);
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

  async changeEntry(
    customer: CustomerKey,
    change: (entry: Entry) => Entry,
  ): Promise<Entry | 'changed-elsewhere'> {
    await this.#connect();
    return this.#current(customer)
      ? this.#suppressions.update(customer.id, change)
      : 'changed-elsewhere';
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
