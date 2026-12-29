import { toHex } from '../../shared/hex.ts';

/** Returns random bytes that nobody can guess. */
export type RandomBytes = (count: number) => Uint8Array;

/** The secret part of an unsubscribe link: 16 bytes are 128 bits. */
export const newLinkCode = (randomBytes: RandomBytes): string => toHex(randomBytes(16));

/** The code in the link of a test email. It belongs to nobody. */
export const TEST_CODE = 'test';

// A letter or digit directly after the code could belong to it, so nothing is cut off then.
const CODE_IN_LINK = new RegExp(`^#([0-9a-f]{32,}|${TEST_CODE})(?![0-9a-z])`, 'i');

/**
 * Finds the code in the part of a link that starts with "#". Email programs can add characters at
 * the end, such as "?utm_source=x" or a full stop. Undefined means that the link has no code.
 */
export const codeFromLink = (hash: string): string | undefined =>
  CODE_IN_LINK.exec(hash)?.[1]?.toLowerCase();
