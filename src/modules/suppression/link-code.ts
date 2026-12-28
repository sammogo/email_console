import { toHex } from '../../shared/hex.ts';

/** Returns random bytes that nobody can guess. */
export type RandomBytes = (count: number) => Uint8Array;

/** The secret part of an unsubscribe link: 16 bytes are 128 bits. */
export const newLinkCode = (randomBytes: RandomBytes): string => toHex(randomBytes(16));
