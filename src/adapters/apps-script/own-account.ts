import type { OwnAccount } from '../../modules/sending/own-account.ts';
import { cleanAddress, customerId, isValidAddress } from '../../modules/suppression/address.ts';
import { toHex } from '../../shared/hex.ts';
import type { AppsScript } from './globals.ts';

/**
 * The account that owns the timer, which is also the one that MailApp sends from. Undefined when
 * Google does not tell it. That must not stop the job, because it still applies unsubscribes.
 */
export function readOwnAccount(apps: AppsScript): OwnAccount | undefined {
  try {
    // Google gives an empty text when the permission is missing.
    const email = cleanAddress(apps.Session.getEffectiveUser().getEmail());
    if (!isValidAddress(email)) return undefined;
    const { Utilities } = apps;
    const sha256 = (text: string) => {
      const { DigestAlgorithm, Charset } = Utilities;
      const bytes = Utilities.computeDigest(DigestAlgorithm.SHA_256, text, Charset.UTF_8);
      // They go from -128 to 127, and a Uint8Array makes them 0 to 255.
      return toHex(Uint8Array.from(bytes));
    };
    return { id: customerId(email, sha256), email };
  } catch {
    return undefined;
  }
}
