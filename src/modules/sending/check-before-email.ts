/** The last check before an email, because the campaign can be days older than an unsubscribe. */
import { cleanAddress } from '../suppression/address.ts';
import { checkRecipient, readEntry } from '../suppression/do-not-send.ts';
import type { EmailParts } from './build-email.ts';
import type { JobDatabase, StoredRecord } from './job-database.ts';
import { JobError } from './job-problem.ts';
import type { SkippedReason } from './outcome-reason.ts';
import { CHOICE, isChosen, type OwnAccount } from './own-account.ts';

export type EmailCheck =
  | { status: 'may-receive' }
  | { status: 'blocked'; reason: SkippedReason }
  /** This copy of the job may not send to anybody, which says nothing about her. */
  | { status: 'not-chosen' };

/**
 * Reads everything in one call, so that no time passes between the answers. Fails when anything is
 * unclear, and then she must not get an email. Needs a link code that buildEmail() accepts.
 */
export function checkBeforeEmail(
  { database, account }: { database: JobDatabase; account: OwnAccount | undefined },
  { path }: Pick<StoredRecord, 'path'>,
  { email, linkCode }: Pick<EmailParts['customer'], 'email' | 'linkCode'>,
): EmailCheck {
  const id = path.slice(path.lastIndexOf('/') + 1);
  const [customer, entry, request, choice] = database.read([
    `customers/${id}`,
    `suppressions/${id}`,
    `unsubscribes/${linkCode}`,
    CHOICE,
  ]);
  // This comes first, because the chosen account decides about her.
  if (!isChosen(choice, account)) return { status: 'not-chosen' };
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
