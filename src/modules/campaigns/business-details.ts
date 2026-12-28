import { cleanAddress, isValidAddress } from '../suppression/address.ts';

/** Who the emails are from. A text is empty when the owner has not entered it. */
export interface BusinessDetails {
  name: string;
  /** Can have several lines. */
  address: string;
  email: string;
  phone: string;
}

export interface BusinessStore {
  /** Gives empty texts for what was never saved. */
  get(): Promise<BusinessDetails>;
  /** Replaces all details. When two devices save, the last one wins. */
  save(details: BusinessDetails): Promise<void>;
}

export interface BusinessServices {
  business: BusinessStore;
}

/** "contact" means that there is neither an email address nor a phone number. */
export type MissingPart = 'name' | 'address' | 'contact';
export type DetailsCheck =
  { status: 'complete' } | { status: 'incomplete'; missing: MissingPart[] };

export type SaveDetailsResult =
  | { status: 'saved'; details: BusinessDetails }
  | { status: 'invalid-email' | 'name-too-long' | 'address-too-long' | 'phone-too-long' };

const MAX_NAME_LENGTH = 100;
const MAX_ADDRESS_LENGTH = 500;
const MAX_PHONE_LENGTH = 50;

const clean = ({ name, address, email, phone }: BusinessDetails): BusinessDetails => ({
  name: name.trim(),
  address: address.trim(),
  email: email.trim(),
  phone: phone.trim(),
});

/** No email may be sent while the saved details are incomplete. */
export function checkDetails(details: BusinessDetails): DetailsCheck {
  const { name, address, email, phone } = clean(details);
  const missing: MissingPart[] = [];
  if (!name) missing.push('name');
  if (!address) missing.push('address');
  if (!email && !phone) missing.push('contact');
  return missing.length === 0 ? { status: 'complete' } : { status: 'incomplete', missing };
}

/** Also saves incomplete details, so that the owner can finish them later. */
export async function saveDetails(
  { business }: BusinessServices,
  typed: BusinessDetails,
): Promise<SaveDetailsResult> {
  const details = clean(typed);
  const { name, address, email, phone } = details;
  if (name.length > MAX_NAME_LENGTH) return { status: 'name-too-long' };
  if (address.length > MAX_ADDRESS_LENGTH) return { status: 'address-too-long' };
  // The check expects lower-case letters, but the footer shows the address as typed.
  if (email && !isValidAddress(cleanAddress(email))) return { status: 'invalid-email' };
  if (phone.length > MAX_PHONE_LENGTH) return { status: 'phone-too-long' };
  await business.save(details);
  return { status: 'saved', details };
}

/**
 * The business details at the end of every email. The result is plain text with line breaks, so
 * make it safe before using it in HTML.
 */
export function footerText(details: BusinessDetails): string {
  const { name, address, email, phone } = clean(details);
  return [name, address, email, phone].filter((text) => text).join('\n');
}
