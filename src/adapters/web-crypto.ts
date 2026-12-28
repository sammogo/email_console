/** The browser's own SHA-256 and random generator. */
import { toHex } from '../shared/hex.ts';

export async function sha256(text: string): Promise<string> {
  const value = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return toHex(new Uint8Array(value));
}

export const randomBytes = (count: number): Uint8Array =>
  crypto.getRandomValues(new Uint8Array(count));
