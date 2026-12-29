/** The last check before an email, because the campaign can be days older than an unsubscribe. */
import { cleanAddress } from '../suppression/address.ts';
import { checkRecipient, readEntry } from '../suppression/do-not-send.ts';
import type { EmailParts } from './build-email.ts';
import type { JobDatabase, StoredRecord } from './job-database.ts';
import { JobError } from './job-problem.ts';
import type { SkippedReason } from './outcome-reason.ts';

export type EmailCheck = { status: 'may-receive' } | { status: 'blocked'; reason: SkippedReason };

/**
 * Reads everything in one call, so that no time passes between the answers. Fails when anything is
 * unclear, and then she must not get an email. Needs a link code that buildEmail() accepts.
 */
export function checkBeforeEmail(
  database: JobDatabase,
  { path }: Pick<StoredRecord, 'path'>,
  { email, linkCode }: Pick<EmailParts['customer'], 'email' | 'linkCode'>,
): EmailCheck {
  const id = path.slice(path.lastIndexOf('/') + 1);
  const [customer, entry, request] = database.read([
    `customers/${id}`,
    `suppressions/${id}`,
    `unsubscribes/${linkCode}`,
  ]);
  const { mayReceive, reasons } = checkRecipient(
    cleanAddress(email),
    entry && readEntry(entry.data),
  );
  // Her request counts from the moment it exists, also when it is not applied yet.
  if (request || reasons.includes('unsubscribed')) return blocked('unsubscribed');
  if (reasons.includes('bounced')) return blocked('bounced');
  if (!customer) return blocked('customer-gone');
  const currentCode = customer.data['linkCode'];
  if (typeof currentCode !== 'string') throw new JobError('damaged-record');
  // She was deleted, and somebody was added again with the same address.
  if (currentCode !== linkCode) return blocked('customer-gone');
  if (!mayReceive) throw new JobError('damaged-record');
  return { status: 'may-receive' };
}

const blocked = (reason: SkippedReason): EmailCheck => ({ status: 'blocked', reason });
