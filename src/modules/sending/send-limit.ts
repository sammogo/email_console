/**
 * Decides whether one more email may be sent now. Every attempt takes a place in the last 24 hours,
 * also when it fails, and `worker/state` holds these places for all copies of the job together. So
 * choosing another account never raises the limit. A copy that is not chosen may send nothing.
 *
 * `worker/state` also names every recipient whose email was started, until her result is saved.
 */
import type { Clock } from '../../shared/clock.ts';
import { HIGHEST_LIMIT, isDailyLimit, readDailyLimit } from './daily-limit.ts';
import type { EmailSender } from './email-sender.ts';
import { hasSentBefore } from './has-sent-before.ts';
import type { HeldRecord } from './job-campaign.ts';
import type { Fields, JobDatabase, StoredRecord } from './job-database.ts';
import { JobError } from './job-problem.ts';
import { isRecipient, readStarted, type StartedEmail } from './left-behind.ts';
import { CHOICE, isChosen, type OwnAccount, type OwnReport } from './own-account.ts';

const SETTING = 'settings/sending';
const STATE = 'worker/state';
const DAY = 24 * 60 * 60_000;
/** Google stops a run after 6 minutes, so an email that was started now cannot leave later. */
const LONGEST_RUN = 6 * 60_000;
/** Another copy of the job can take places at the same moment. */
export const START_TRIES = 5;

export interface LimitServices {
  database: JobDatabase;
  gmail: Pick<EmailSender, 'emailsLeft'>;
  clock: Clock;
  /** Undefined when the job could not read its own address. */
  account: OwnAccount | undefined;
}

export type StartResult =
  | { status: 'started'; updateTime: string }
  /** Certainly not saved: the record or the chosen account changed, or there is no place left. */
  | { status: 'not-started' };

/**
 * Call open() once in a run, and for each email: isReached(), start(), and after handing it over
 * either settle() or giveBack().
 */
export class SendLimit {
  readonly #services: LimitServices;
  /** Whether the owner had chosen this account when it was read last. */
  #isChosen = false;
  #limit = 0;
  /** How many emails this account may still send in this run. Not a number until Gmail said so. */
  #gmailLeft = NaN;
  /** When the emails of the last 24 hours were sent at the latest. The newest is at the end. */
  #sentAt: Date[] = [];
  /** Everybody who was started, as `worker/state` names them. */
  #started: StartedEmail[] = [];
  /** Those whose result is saved. They leave `worker/state` together with its next change. */
  readonly #forgotten = new Set<string>();
  #updateTime: string | undefined;

  constructor(services: LimitServices) {
    this.#services = services;
  }

  /** Reads everything that limits this run. Any problem here means that nothing may be sent. */
  open(): void {
    this.#read([]);
    if (this.#recent().length < this.#limit) this.#gmailLeft = this.#services.gmail.emailsLeft();
  }

  /**
   * Everybody whose email was started by any run, and whose result can be missing. Every copy may
   * ask, also before open(). A damaged state names nobody here, because open() reports it.
   */
  listStarted(): StartedEmail[] {
    try {
      return readStarted(this.#services.database.read([STATE])[0]);
    } catch (error) {
      if (error instanceof JobError && error.problem === 'damaged-record') return [];
      throw error;
    }
  }

  /** Call this only when her result is certainly saved. `started` is the record before start(). */
  forget(started: StartedEmail): void {
    this.#forgotten.add(keyOf(started));
  }

  isReached(): boolean {
    return !this.#isChosen || this.isFull();
  }

  /** Whether this account is the chosen one, and must wait until it may send more. */
  isFull(): boolean {
    // Written like this, a strange answer of Gmail also means that nothing is left.
    const isEmpty = !(this.#gmailLeft >= 1);
    return this.#isChosen && (isEmpty || this.#recent().length >= this.#limit);
  }

  /** The limit of the owner, as it was read last. */
  get dailyLimit(): number {
    return this.#limit;
  }

  /**
   * When an email can be sent again at the latest. Undefined unless a limit was certainly reached,
   * so also when this account is not chosen or something could not be read. Pass true when Gmail
   * refused an email because of its own limit.
   */
  reachedUntil(isRefused: boolean): Date | undefined {
    if (!this.#isChosen) return undefined;
    const recent = this.#recent().map((at) => at.getTime());
    // The place that must become free before the number of places is below the limit.
    const place = recent.sort((a, b) => a - b)[recent.length - this.#limit];
    if (place !== undefined) return new Date(place + DAY);
    // Gmail does not tell when it continues, but its limit is also for 24 hours.
    return isRefused || this.#gmailLeft < 1 ? new Date(this.#now() + DAY) : undefined;
  }

  /**
   * Takes a place and saves `data` in one step. Only after "started" may the email be sent. An error
   * can leave a place taken that nobody uses, but never the reverse. This can take several tries, so
   * the caller must know how old its own checks are. Every new try needs the records in `required`.
   *
   * The same step removes an old limit from `report`, so the owner never reads that nothing is sent
   * while an email leaves. Only the last try goes without it, because sending is more important.
   */
  start(
    { path, updateTime }: HeldRecord,
    data: Fields,
    required: readonly string[] = [],
    report?: OwnReport,
  ): StartResult {
    for (let tries = 0; tries < START_TRIES; tries++) {
      // This comes first, so that the checks below stay the last thing before saving.
      if (tries > 0) report?.lookAgain();
      // Usually only the places were changed, and then she keeps her turn.
      const isChanged = tries > 0 && !this.#isAsBefore(path, updateTime, required);
      if (isChanged || this.isReached()) return { status: 'not-started' };
      const isLast = tries === START_TRIES - 1;
      const withdrawal = (!isLast && report?.withdrawal()) || [];
      // The time of this try, so that the place is never free too early.
      const sentAt = [...this.#recent(), new Date(this.#now() + LONGEST_RUN)];
      const started = this.#remembered();
      if (isRecipient(path)) started.push({ path, updateTime });
      const result = this.#services.database.save([
        { path, updateTime, data },
        { path: STATE, updateTime: this.#updateTime, data: { sentAt, started } },
        ...withdrawal,
      ]);
      if (result.status === 'saved') {
        if (withdrawal.length > 0) report!.forget();
        this.#sentAt = sentAt;
        this.#started = started;
        this.#updateTime = result.updateTimes[1];
        this.#gmailLeft -= 1;
        return { status: 'started', updateTime: result.updateTimes[0]! };
      }
    }
    throw new JobError('places-not-saved');
  }

  /**
   * The email that was started last has left by now. This is saved together with the next one. When
   * there is none, its place only becomes free a few minutes later than necessary.
   */
  settle(): void {
    this.#sentAt = [...this.#sentAt.slice(0, -1), this.#services.clock.now()];
  }

  /** The email that was started last was certainly not sent, so its place is free again. */
  giveBack(): void {
    const sentAt = this.#sentAt.slice(0, -1);
    const data = { sentAt, started: this.#remembered() };
    const change = { path: STATE, updateTime: this.#updateTime, data };
    const result = this.#services.database.save([change]);
    // Otherwise another copy took a place meanwhile. One place too many in use does no harm.
    if (result.status === 'saved') {
      this.#sentAt = sentAt;
      this.#updateTime = result.updateTimes[0];
    }
  }

  #isAsBefore(path: string, updateTime: string, required: readonly string[]): boolean {
    const [record, ...others] = this.#read([path, ...required]);
    return record?.updateTime === updateTime && others.every((other) => other !== undefined);
  }

  /** Brings the choice, the limit and the places up to date, and returns the other records. */
  #read(paths: string[]): (StoredRecord | undefined)[] {
    const records = this.#readRecords([SETTING, STATE, CHOICE, ...paths]);
    const [setting, state, choice, ...others] = records;
    this.#isChosen = isChosen(choice, this.#services.account);
    // The limit and the places are then the business of the chosen account, also when damaged.
    if (!this.#isChosen) return others;
    this.#limit = limitIn(setting);
    this.#started = readStarted(state);
    const sentAt = this.#timesIn(state);
    if (sentAt) {
      this.#sentAt = sentAt;
      this.#updateTime = state!.updateTime;
    } else {
      this.#startAgain(state);
    }
    return others;
  }

  /** A record that cannot be read concerns all recipients here, so it must end the run. */
  #readRecords(paths: string[]): (StoredRecord | undefined)[] {
    try {
      return this.#services.database.read(paths);
    } catch (error) {
      const isDamaged = error instanceof JobError && error.problem === 'damaged-record';
      throw isDamaged ? new JobError('damaged-limit') : error;
    }
  }

  /** Nothing when the state is missing or damaged. */
  #timesIn(state: StoredRecord | undefined): Date[] | undefined {
    const sentAt = state?.data['sentAt'];
    // A time far in the future would take a place for ever.
    const latest = this.#now() + DAY;
    const isTime = (at: unknown) => at instanceof Date && at.getTime() <= latest;
    return Array.isArray(sentAt) && sentAt.every(isTime) ? (sentAt as Date[]) : undefined;
  }

  /**
   * Saves a new state. Unless nothing was ever sent, nobody knows how many emails left in the last
   * 24 hours. Finding out could use up the free reads, so all places are taken for that time.
   */
  #startAgain(state: StoredRecord | undefined): void {
    const { database } = this.#services;
    const isFirst = !state && !hasSentBefore(database);
    const latest = new Date(this.#now() + LONGEST_RUN);
    const sentAt = isFirst ? [] : Array.from({ length: HIGHEST_LIMIT }, () => latest);
    const result = database.save([
      { path: STATE, updateTime: state?.updateTime, data: { sentAt } },
    ]);
    if (result.status === 'changed') throw new JobError('places-not-saved');
    if (!isFirst) throw new JobError('lost-places');
    this.#sentAt = sentAt;
    this.#updateTime = result.updateTimes[0];
  }

  #remembered(): StartedEmail[] {
    return this.#started.filter((one) => !this.#forgotten.has(keyOf(one)));
  }

  #recent(): Date[] {
    const now = this.#now();
    return this.#sentAt.filter((at) => now - at.getTime() < DAY);
  }

  #now(): number {
    return this.#services.clock.now().getTime();
  }
}

const keyOf = ({ path, updateTime }: StartedEmail): string => `${path} ${updateTime}`;

/** A damaged limit can have been a low one, so the default could be too high. */
function limitIn(setting: StoredRecord | undefined): number {
  const saved = setting?.data['dailyLimit'];
  if (saved !== undefined && !isDailyLimit(saved)) throw new JobError('damaged-limit');
  return readDailyLimit(saved);
}
