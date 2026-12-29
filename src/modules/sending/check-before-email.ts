/** The last check before an email, because the campaign can be days older than an unsubscribe. */
import { cleanAddress } from '../suppression/address.ts';
import { checkRecipient, readEntry } from '../suppression/do-not-send.ts';
import type { EmailParts } from './build-email.ts';
import { ERASURES } from './erased.ts';
import type { JobDatabase, StoredRecord } from './job-database.ts';
import { JobError } from './job-problem.ts';
import { campaignOf } from './left-behind.ts';
import type { SkippedReason } from './outcome-reason.ts';
import { CHOICE, isChosen, type OwnAccount } from './own-account.ts';

export type EmailCheck =
  | { status: 'may-receive' }
  | { status: 'blocked'; reason: SkippedReason }
  /** This copy of the job may not send to anybody, which says nothing about her. */
  | { status: 'not-chosen' }
  /** The owner paused or cancelled the campaign, which says nothing about her either. */
  | { status: 'not-running' };

/** Whether a campaign may send. One that does not exist may not. */
export const isRunning = (campaign: Pick<StoredRecord, 'data'> | undefined): boolean =>
  campaign?.data['status'] === 'running';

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
  const [customer, entry, request, campaign, choice] = database.read([
    `customers/${id}`,
    `suppressions/${id}`,
    `unsubscribes/${linkCode}`,
    campaignOf(path),
    CHOICE,
  ]);
  // This comes first, because the chosen account decides about her, and only in a running campaign.
  if (!isChosen(choice, account)) return { status: 'not-chosen' };
  if (!isRunning(campaign)) return { status: 'not-running' };
  const { mayReceive, reasons } = checkRecipient(
    cleanAddress(email),
    entry && readEntry(entry.data),
  );
  const isGone = isGoneWith(linkCode, customer);
  // This second call is rare, and nothing that it finds can allow the email. It comes before the
  // other reasons, because only this one also erases her name and address.
  if (isGone && database.read([`${ERASURES}/${linkCode}`])[0]) return blocked('customer-deleted');
  // Her request counts from the moment it exists, also when it is not applied yet.
  if (request || reasons.includes('unsubscribed')) return blocked('unsubscribed');
  if (reasons.includes('bounced')) return blocked('bounced');
  if (isGone) return blocked('customer-gone');
  // The entry on the list or the customer is damaged.
  if (!mayReceive || customer?.data['linkCode'] !== linkCode) throw new JobError('damaged-record');
  return { status: 'may-receive' };
}

/** Whether the owner deleted her, for somebody who gets no email anyway. */
export function isDeleted(database: JobDatabase, path: string, linkCode: string): boolean {
  const id = path.slice(path.lastIndexOf('/') + 1);
  const [customer, erasure] = database.read([`customers/${id}`, `${ERASURES}/${linkCode}`]);
  return erasure !== undefined && isGoneWith(linkCode, customer);
}

/** With another code, somebody was added again with the same address. A damaged one says nothing. */
function isGoneWith(linkCode: string, customer: StoredRecord | undefined): boolean {
  if (!customer) return true;
  const current = customer.data['linkCode'];
  return typeof current === 'string' && current !== linkCode;
}

const blocked = (reason: SkippedReason): EmailCheck => ({ status: 'blocked', reason });
