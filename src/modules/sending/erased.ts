/** What the cloud job saves in place of a customer's name and address. */

/** Each request to erase a customer, by her link code. It never holds a name or address. */
export const ERASURES = 'erasures';

/** The recipient of a campaign. Her ID and link code stay, so that the entry is known to be hers. */
export const ERASED = { email: '', firstName: '', lastName: '', isErased: true } as const;

/** The result of somebody who was deleted before she got her email. */
export const DELETED = { status: 'skipped', reason: 'customer-deleted', ...ERASED } as const;

/** The previewed customer of a test email. An empty ID is that of a made-up customer. */
export const NOBODY = { customerId: '', firstName: '', lastName: '' } as const;
