/** The rules for email addresses. Blocking an address relies on every ticket using these. */

/** Calculates the SHA-256 value of a text as lower-case hexadecimal text. */
export type Sha256 = (text: string) => Promise<string>;

const MAX_LENGTH = 254;
// Only letters without accents, so that the database changes capitals in the same way.
const ADDRESS = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/;

export const cleanAddress = (typed: string): string => typed.trim().toLowerCase();

/** Expects an address from cleanAddress(). */
export const isValidAddress = (address: string): boolean =>
  address.length <= MAX_LENGTH && ADDRESS.test(address);

/**
 * One address always has the same ID, so it cannot belong to two customers. The cloud job calculates
 * SHA-256 without promises, and then the ID comes at once.
 */
export const customerId = <Id extends string | Promise<string>>(
  address: string,
  sha256: (text: string) => Id,
): Id => sha256(cleanAddress(address));
