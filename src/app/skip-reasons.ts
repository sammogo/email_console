import type { SkippedCustomer, SkipReason } from '../modules/campaigns/recipients.ts';
import type { Customer } from '../modules/contacts/customers.ts';

const REASONS: Record<SkipReason, string> = {
  unsubscribed: 'Unsubscribed',
  bounced: 'Bounced',
  'excluded-group': 'In a group that you left out',
  'invalid-address': 'The email address is not valid',
  'damaged-entry': 'The do-not-send entry is damaged',
};

/** Puts the skipped customers together by reason. A reason without customers is left out. */
export const byReason = (skipped: SkippedCustomer[]): { label: string; customers: Customer[] }[] =>
  Object.entries(REASONS)
    .map(([reason, label]) => ({
      label,
      customers: skipped.filter((one) => one.reason === reason).map(({ customer }) => customer),
    }))
    .filter(({ customers }) => customers.length > 0);
