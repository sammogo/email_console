import type { Clock } from '../../shared/clock.ts';
import { cleanAddress, customerId, isValidAddress, type Sha256 } from '../suppression/address.ts';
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
}

export type TypedCustomer = Pick<Customer, 'email' | 'firstName' | 'lastName'>;

export interface CustomerStore {
  /**
   * Saves a customer and her unsubscribe link in one step.
   * Returns false, and changes nothing, when a customer with this ID exists.
   */
  add(customer: Customer): Promise<boolean>;
  get(id: string): Promise<Customer | undefined>;
  /** Counts the customers without reading them. */
  count(): Promise<number>;
  /** Reads at most `limit` customers, newest first, starting after the given one. */
  list(limit: number, after?: Customer): Promise<Customer[]>;
}

export type AddResult =
  | { status: 'added'; customer: Customer }
  | { status: 'exists'; id: string }
  | { status: 'invalid-address' | 'name-too-long' };

export interface AddServices {
  customers: CustomerStore;
  clock: Clock;
  sha256: Sha256;
  randomBytes: RandomBytes;
}

const MAX_NAME_LENGTH = 100;

export async function addCustomer(
  { customers, clock, sha256, randomBytes }: AddServices,
  typed: TypedCustomer,
): Promise<AddResult> {
  const email = cleanAddress(typed.email);
  const firstName = typed.firstName.trim();
  const lastName = typed.lastName.trim();
  if (!isValidAddress(email)) return { status: 'invalid-address' };
  if (Math.max(firstName.length, lastName.length) > MAX_NAME_LENGTH) {
    return { status: 'name-too-long' };
  }

  const id = await customerId(email, sha256);
  const linkCode = newLinkCode(randomBytes);
  const customer = { id, email, firstName, lastName, linkCode, createdAt: clock.now() };
  return (await customers.add(customer)) ? { status: 'added', customer } : { status: 'exists', id };
}

/** Empty when the customer has no names. */
export const fullName = ({ firstName, lastName }: Pick<Customer, 'firstName' | 'lastName'>) =>
  `${firstName} ${lastName}`.trim();
