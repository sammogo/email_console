import type { Clock } from '../../shared/clock.ts';
import { cleanAddress, customerId, isValidAddress, type Sha256 } from '../suppression/address.ts';
import type { CurrentCustomers, CustomerKey } from '../suppression/do-not-send.ts';
import { newLinkCode, type RandomBytes } from '../suppression/link-code.ts';

export interface Customer {
  /** The SHA-256 value of the address. */
  id: string;
  /** In lower-case letters. */
  email: string;
  firstName: string;
  lastName: string;
  /** The secret part of her unsubscribe link. */
  linkCode: string;
  createdAt: Date;
  /** Missing when she was never in a group. IDs of deleted groups can remain, so ignore those. */
  groupIds?: string[];
  /** The owner chose that emails to this address use no name. */
  neutralGreeting?: true;
}

export type TypedCustomer = Pick<Customer, 'email' | 'firstName' | 'lastName'>;

/** Firestore allows no more values in one query. */
export const GROUPS_PER_READ = 30;

export interface CustomerStore extends CurrentCustomers {
  /**
   * Saves a customer and her unsubscribe link in one step.
   * Returns false, and changes nothing, when another customer has this ID. With the same link code
   * it is this customer, who was already saved when an earlier answer was lost.
   */
  add(customer: Customer): Promise<boolean>;
  get(id: string): Promise<Customer | undefined>;
  /**
   * Reads each ID once, in several steps, and leaves out those that no customer has. What was read
   * last comes last, because a customer can change between two steps.
   */
  getMany(ids: string[]): Promise<Customer[]>;
  /**
   * Reads all customers at one moment. With pages, a customer whose address changes meanwhile
   * could be missed or read twice.
   */
  listAll(): Promise<Customer[]>;
  /**
   * Reads everyone who is in at least one of these groups at one moment, and each of them once.
   * Refuses an empty list and more than GROUPS_PER_READ groups.
   */
  listInGroups(groupIds: string[]): Promise<Customer[]>;
  /** Counts the customers without reading them. */
  count(): Promise<number>;
  /** Reads at most `limit` customers, newest first, starting after the given one. */
  list(limit: number, after?: Customer): Promise<Customer[]>;
  /** Reads at most `limit` customers whose field starts with a text from searchText(). */
  startingWith(field: SearchField, text: string, limit: number): Promise<Customer[]>;
  /**
   * Saves other names or another address in one step. Another address means another ID: her record
   * moves there, carryOver() decides what blocks it, and her link then points to both IDs. The old
   * ID is remembered with her link code, so that an import does not add her a second time.
   * Changes nothing unless it returns "saved".
   */
  edit(before: Customer, after: EditedCustomer): Promise<EditStatus>;
  /**
   * Deletes the customer, and asks the cloud job in the same step to erase her from the campaigns.
   * The request holds no name or address. Her link and do-not-send entry stay, for links in old
   * emails. Returns false, and changes nothing, when she no longer has this ID.
   */
  remove(customer: CustomerKey): Promise<boolean>;
  /** Whether the cloud job still has to erase somebody who was deleted. */
  hasOpenErasures(): Promise<boolean>;
  /** Finds a customer whose address may have changed. */
  withLinkCode(linkCode: string): Promise<Customer | undefined>;
  /** Counts the customers in a group without reading them. */
  countInGroup(groupId: string): Promise<number>;
  /** Reads at most `limit` customers of a group, sorted by ID, starting after the given one. */
  listInGroup(groupId: string, limit: number, after?: Customer): Promise<Customer[]>;
  /**
   * Puts her in a group or takes her out, and leaves her other groups as they are by now.
   * Changes nothing unless it returns "saved".
   */
  setInGroup(customer: CustomerKey, groupId: string, isMember: boolean): Promise<InGroupStatus>;
  /**
   * Does the same for many customers in one step, and saves only those who are not yet as asked.
   * Returns the results in the same order. When the answer to a save was lost, they are still those
   * of that save. Changes nothing when the group no longer exists.
   */
  setManyInGroup(
    customers: CustomerKey[],
    groupId: string,
    isMember: boolean,
  ): Promise<ManyInGroupStatus[] | 'group-missing'>;
  /** Takes at most `limit` customers out of a group in one step, and returns how many. */
  emptyGroup(groupId: string, limit: number): Promise<number>;
}

export type SearchField = 'firstName' | 'lastName' | 'email';
export type EditedCustomer = TypedCustomer & Pick<Customer, 'id'>;
export type InGroupStatus = 'saved' | 'changed-elsewhere' | 'group-missing';
/** "missing" means that she was deleted or has another address by now. */
export type ManyInGroupStatus = 'changed' | 'unchanged' | 'missing';
export type EditStatus = 'saved' | 'exists' | 'missing' | 'damaged-entry';

interface TypingMistake {
  status: 'invalid-address' | 'name-too-long';
}
export type AddResult =
  { status: 'added'; customer: Customer } | { status: 'exists'; id: string } | TypingMistake;
/** The ID belongs to the typed address. */
export type EditResult =
  | { status: 'saved'; id: string }
  | { status: Exclude<EditStatus, 'saved'>; id: string }
  | TypingMistake;

export interface AddServices {
  customers: CustomerStore;
  clock: Clock;
  sha256: Sha256;
  randomBytes: RandomBytes;
}

const MAX_NAME_LENGTH = 100;
const SEARCH_FIELDS: SearchField[] = ['firstName', 'lastName', 'email'];
const MATCHES_PER_FIELD = 50;

/** Returns the customer as she is saved, or the reason why she cannot be. */
export function cleanCustomer(typed: TypedCustomer): TypedCustomer | TypingMistake {
  const email = cleanAddress(typed.email);
  const firstName = typed.firstName.trim();
  const lastName = typed.lastName.trim();
  if (!isValidAddress(email)) return { status: 'invalid-address' };
  if (Math.max(firstName.length, lastName.length) > MAX_NAME_LENGTH) {
    return { status: 'name-too-long' };
  }
  return { email, firstName, lastName };
}

export async function addCustomer(
  { customers, clock, sha256, randomBytes }: AddServices,
  typed: TypedCustomer,
): Promise<AddResult> {
  const cleaned = cleanCustomer(typed);
  if ('status' in cleaned) return cleaned;
  const id = await customerId(cleaned.email, sha256);
  const linkCode = newLinkCode(randomBytes);
  const customer = { id, ...cleaned, linkCode, createdAt: clock.now() };
  return (await customers.add(customer)) ? { status: 'added', customer } : { status: 'exists', id };
}

export async function editCustomer(
  { customers, sha256 }: Pick<AddServices, 'customers' | 'sha256'>,
  before: Customer,
  typed: TypedCustomer,
): Promise<EditResult> {
  const cleaned = cleanCustomer(typed);
  if ('status' in cleaned) return cleaned;
  const id = await customerId(cleaned.email, sha256);
  return { status: await customers.edit(before, { id, ...cleaned }), id };
}

/** Searching compares texts in this form, so capitals make no difference. */
export const searchText = (text: string): string => text.trim().toLowerCase();

export interface Found {
  customers: Customer[];
  /** False when more customers can match than were read. */
  complete: boolean;
}

/** Finds customers by the start of a name or address. Returns undefined for an empty search. */
export async function findCustomers(
  customers: CustomerStore,
  typed: string,
): Promise<Found | undefined> {
  const text = searchText(typed);
  if (!text) return undefined;
  const matches = await Promise.all(
    SEARCH_FIELDS.map((field) => customers.startingWith(field, text, MATCHES_PER_FIELD)),
  );
  return {
    // Her name and her address can both match.
    customers: [...new Map(matches.flat().map((customer) => [customer.id, customer])).values()],
    complete: matches.every(({ length }) => length < MATCHES_PER_FIELD),
  };
}

/** Empty when the customer has no names. */
export const fullName = ({ firstName, lastName }: Pick<Customer, 'firstName' | 'lastName'>) =>
  `${firstName} ${lastName}`.trim();
