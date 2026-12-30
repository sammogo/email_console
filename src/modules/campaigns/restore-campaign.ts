/**
 * What a campaign from a backup becomes when it no longer exists. Nobody knows what was sent after
 * the backup was made, so nothing of it may ever be sent by itself. The cloud job looks only at
 * "running" campaigns, and only for recipients who are "waiting" or "sending". None of these three
 * can come from here, and the rules of the database refuse them too.
 */
import { ERASED } from '../sending/erased.ts';
import { newCounts, readCounts, type CampaignCounts } from './counts.ts';

type Fields = Record<string, unknown>;

/** A draft can only be sent when the owner reviews and confirms it again. */
export const restoredStatus = (status: unknown): 'draft' | 'cancelled' | 'finished' =>
  status === 'draft' || status === 'finished' ? status : 'cancelled';

/** `status` is that of her campaign in the backup. */
export function restoreRecipient(recipient: Fields, status: unknown): Fields {
  const isOpen = recipient['status'] === 'waiting' || recipient['status'] === 'cancelled';
  // Nobody knows whether Gmail got the email. In a finished campaign, nobody can be left over.
  if (recipient['status'] === 'sending' || (isOpen && restoredStatus(status) === 'finished')) {
    return { ...recipient, status: 'uncertain', reason: 'run-stopped' };
  }
  return isOpen ? { ...recipient, status: 'cancelled' } : recipient;
}

/**
 * Takes the name and address out of the entry of a deleted customer, in the way of the cloud job. She
 * is known by her link code, so it also finds her under an earlier address, and never somebody who
 * was added again. Her result stays, so the numbers of the campaign do too.
 */
export const eraseIfDeleted = (recipient: Fields, deleted: ReadonlySet<unknown>): Fields =>
  deleted.has(recipient['linkCode']) ? { ...recipient, ...ERASED } : recipient;

/**
 * `recipients` are the results of restoreRecipient(). The backup leaves them out for some finished
 * campaigns, and then the saved counts are all that is known.
 */
export function restoreCampaign(campaign: Fields, recipients: Fields[]): Fields {
  const { progressAt: _progressAt, problem: _problem, counts, ...others } = campaign;
  const status = restoredStatus(campaign['status']);
  if (status === 'draft') return campaign;
  return {
    ...others,
    status,
    counts: recipients.length > 0 ? countResults(recipients) : readCounts(counts),
  };
}

/** Whoever is "cancelled" is only a part of the total. */
function countResults(recipients: Fields[]): CampaignCounts {
  const having = (status: string) => recipients.filter((one) => one['status'] === status).length;
  return {
    ...newCounts(recipients.length),
    sent: having('sent'),
    failed: having('failed'),
    uncertain: having('uncertain'),
    skipped: having('skipped'),
  };
}
