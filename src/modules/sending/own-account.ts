/**
 * The Gmail account of this copy of the cloud job. Every copy reports itself, so that the owner can
 * choose it, but only the chosen one may send.
 */
import type { Clock } from '../../shared/clock.ts';
import type { EmailSender } from './email-sender.ts';
import type { Fields, JobDatabase, StoredRecord } from './job-database.ts';
import type { LimitReached } from './sending-account.ts';

export interface OwnAccount {
  /** The same ID that the panel uses for this address. */
  id: string;
  /** From cleanAddress(). */
  email: string;
}

/** Where the owner's choice is. Read it together with everything else that allows an email. */
export const CHOICE = 'settings/sender';

/** Any doubt means "no": no choice, a damaged one, or an own address that could not be read. */
export const isChosen = (
  choice: StoredRecord | undefined,
  account: OwnAccount | undefined,
): boolean => account !== undefined && choice?.data['senderId'] === account.id;

export interface ReportServices {
  database: JobDatabase;
  gmail: Pick<EmailSender, 'emailsLeft'>;
  clock: Clock;
}

/**
 * Saves what readSender() reads in the panel. `limitReached` is missing when this run did not stop
 * because of a limit. The panel may not read `worker/state`, so this is how the owner learns it.
 */
export function reportAccount(
  { database, gmail, clock }: ReportServices,
  { id, email }: OwnAccount,
  limitReached?: LimitReached,
): void {
  const path = `senders/${id}`;
  const emailsLeft = gmail.emailsLeft();
  const [before] = database.read([path]);
  const data: Fields = { email, lastRunAt: clock.now(), emailsLeft };
  if (limitReached) data['limitReached'] = { ...limitReached };
  // The database cannot remove a field, so null replaces the one of an earlier run.
  else if (before?.data['limitReached']) data['limitReached'] = null;
  // When this is refused, another copy of the same account reported at this moment.
  database.save([{ path, updateTime: before?.updateTime, data }]);
}
