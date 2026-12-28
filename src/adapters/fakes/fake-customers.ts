import type { Customer, CustomerStore } from '../../modules/contacts/customers.ts';
import { fakeError } from './fake-error.ts';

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

  #connect(): Promise<void> {
    return this.offline
      ? Promise.reject(fakeError('unavailable', 'No connection.'))
      : Promise.resolve();
  }
}
