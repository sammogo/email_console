/**
 * The Gmail account of this copy of the cloud job. Every copy reports itself, so that the owner can
 * choose it, but only the chosen one may send.
 */
import type { Clock } from '../../shared/clock.ts';
import type { EmailSender } from './email-sender.ts';
import type { Fields, JobDatabase, RecordChange, StoredRecord } from './job-database.ts';
import { JobError } from './job-problem.ts';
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
  /** Undefined when the job could not read its own address. */
  account: OwnAccount | undefined;
}

/** How often reading the own report may fail in a run, before the emails go on without it. */
const MAX_FAILURES = 3;

/**
 * What the owner sees of this account. The report of an earlier run can say that a limit is reached,
 * so the first email of a run removes that in the same step in which it is started.
 */
export class OwnReport {
  readonly #services: ReportServices;
  /** What this run knows: the record, or that there is none. Undefined when it must be read first. */
  #known: { record: StoredRecord | undefined } | undefined;
  /** The last look failed, so there may be an old limit that nobody knows of. */
  #isUnread = false;
  #failures = 0;

  constructor(services: ReportServices) {
    this.#services = services;
  }

  /**
   * Call this before sending. It never throws, because sending does not depend on the report. If the
   * record cannot be read, save() tries again and reports the problem. Otherwise save() needs no
   * second read.
   */
  look(): void {
    const { database, account } = this.#services;
    this.#known = undefined;
    this.#isUnread = false;
    try {
      // Nothing is sent without an own account.
      this.#known = { record: database.read([pathOf(account!)])[0] };
    } catch {
      this.#isUnread = true;
      this.#failures += 1;
    }
  }

  /**
   * Call this for each email, before its checks, so that nothing comes between them and saving. It
   * reads only after a failed look, and not for ever, because a slow answer holds up the emails.
   */
  lookIfUnread(): void {
    if (this.#isUnread && this.#failures < MAX_FAILURES) this.look();
  }

  /** The change that removes an old limit. Empty when there is none, as in most runs. */
  withdrawal(): RecordChange[] {
    const record = this.#known?.record;
    if (!record?.data['limitReached']) return [];
    const { path, updateTime } = record;
    // The database cannot remove a field, so null replaces it.
    return [{ path, updateTime, data: { limitReached: null } }];
  }

  /** Call this after a withdrawal was refused, because the record may have changed. */
  lookAgain(): void {
    if (this.withdrawal().length > 0) this.look();
    else this.lookIfUnread();
  }

  /** Call this after the withdrawal was saved. */
  forget(): void {
    this.#known = undefined;
  }

  /**
   * Saves what readSender() reads in the panel. `limitReached` is missing when this run did not stop
   * because of a limit. The panel may not read `worker/state`, so this is how the owner learns it.
   */
  save(limitReached: LimitReached | undefined): void {
    const { database, gmail, clock, account } = this.#services;
    if (!account) throw new JobError('no-own-address');
    const path = pathOf(account);
    const { email } = account;
    const report = { email, lastRunAt: clock.now(), emailsLeft: gmail.emailsLeft() };
    const saveOver = (before: StoredRecord | undefined) => {
      const data: Fields = { ...report };
      if (limitReached) data['limitReached'] = { ...limitReached };
      else if (before?.data['limitReached']) data['limitReached'] = null;
      return database.save([{ path, updateTime: before?.updateTime, data }]).status === 'saved';
    };
    if (this.#known && saveOver(this.#known.record)) return;
    // When this is refused, another copy of the same account reported at this moment.
    saveOver(database.read([path])[0]);
  }
}

const pathOf = ({ id }: OwnAccount) => `senders/${id}`;
