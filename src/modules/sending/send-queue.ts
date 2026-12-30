/**
 * Sends the waiting emails of all running campaigns, each at most once.
 *
 * For every recipient, the order is: save "sending", hand the email to Gmail, save the result. Two
 * runs can work at the same time in different Google accounts, without a shared lock. Only the one
 * whose "sending" was certainly saved may send. When a run stops after that, nobody can know whether
 * Gmail has the email, so a later run makes the recipient "uncertain" and never sends to her again.
 *
 * Right before "sending" is saved, the job looks for new requests to unsubscribe, and then reads
 * whether she may still get the email. The first of these two moments counts: whoever unsubscribed
 * before it gets nothing, whichever of her links she used. If she does so between this moment and
 * the handing over, which is always less than a minute, she can still get this one email.
 *
 * The same check reads which account the owner chose. Every copy of the job applies requests, erases
 * deleted customers, ends old "sending" entries and reports itself, but only the copy of the chosen
 * account sends.
 *
 * The owner can pause or cancel a campaign at any moment. The check reads that too, and the job reads
 * it once more right before Gmail gets the email. When the campaign stopped before that, the
 * recipient waits again and takes no place in the daily limit. After it, only this one email leaves.
 *
 * The tests that the owner asked for come before all campaigns, in the same steps. Their own last
 * check is that the address belongs to somebody who may use the panel.
 */
import type { Clock } from '../../shared/clock.ts';
import { remaining } from '../campaigns/counts.ts';
import type { TemplatePicture } from '../templates/pictures.ts';
import { applyRequests } from './apply-requests.ts';
import { buildEmail } from './build-email.ts';
import { picturesOf, readPictures } from './campaign-pictures.ts';
import { checkBeforeEmail, isDeleted, isRunning } from './check-before-email.ts';
import type { EmailMessage, EmailSender } from './email-sender.ts';
import { eraseCustomers } from './erase-customers.ts';
import { DELETED } from './erased.ts';
import { handOver, type SendResult } from './hand-over.ts';
import { readCampaign, readCounted, readRecipient, type JobCampaign } from './job-campaign.ts';
import type { JobDatabase, StoredRecord } from './job-database.ts';
import { JobError, type JobProblem } from './job-problem.ts';
import {
  approvalOf,
  checkBeforeTest,
  endTest,
  findTests,
  readTestEmail,
  saveDelay,
  saveTestOutcome,
  STOPPED,
} from './job-test-email.ts';
import { campaignOf, type StartedEmail } from './left-behind.ts';
import { OpenRequests } from './open-requests.ts';
import { OwnReport, type OwnAccount } from './own-account.ts';
import { saveOutcome, type Outcome } from './save-outcome.ts';
import { SendLimit } from './send-limit.ts';
import type { LimitReached } from './sending-account.ts';
import type { TestFailure } from './test-status.ts';

export interface QueueServices {
  database: JobDatabase;
  gmail: EmailSender;
  /** Every copy of the job runs on Google's servers, so all copies have the same time. */
  clock: Clock;
  siteAddress: string;
  /** Undefined when the job could not read its own address. Then it sends nothing. */
  account: OwnAccount | undefined;
}

const MINUTE = 60_000;
/** Google stops a run after 6 minutes. From this time on, no other email is started. */
const LAST_START = 4.5 * MINUTE;
/** An email that takes this long to start is not sent. So a run sends nothing after 5.5 minutes. */
const LATEST_HAND_OVER = MINUTE;
/** A run cannot last this long, so the one that saved "sending" has certainly ended. */
const UNCERTAIN_AFTER = 10 * MINUTE;
const MAX_ATTEMPTS = 3;
/** After this many problems in a row, the cause is probably not the recipients. */
const MAX_TROUBLES = 3;
/** With more at once, a run that ends early has used more free reads for nothing. */
const BATCH = 20;
const MAX_CAMPAIGNS = 100;

/** What can become of an email after it was started. */
type SentOutcome = Exclude<Outcome, { status: 'skipped' }>;

/** An email whose "sending" is saved. */
interface StartedMessage {
  email: EmailMessage;
  /** How many tries there were before this one. */
  attempts: number;
  sendingAt: Date;
  /** Asked right before Gmail gets the email. */
  mayLeave: () => boolean;
}

/** These concern only one campaign or recipient. Any other problem ends the whole run. */
const LOCAL_PROBLEMS: JobProblem[] = [
  'refused-request',
  'damaged-record',
  'result-not-saved',
  'damaged-campaign',
  'damaged-pictures',
];

/** What is saved after an answer of Gmail that ends her turn for good. */
const OUTCOMES = {
  sent: { status: 'sent' },
  failed: { status: 'failed', reason: 'refused-by-gmail' },
  temporary: { status: 'failed', reason: 'tried-3-times' },
  uncertain: { status: 'uncertain', reason: 'unknown-answer' },
} satisfies Partial<Record<SendResult, SentOutcome>>;

/**
 * One run of the job. When one campaign has a problem, the others still get their turn. The first
 * problem is thrown at the end, so that Google reports it.
 */
export function sendQueue(services: QueueServices): { sent: number } {
  return new QueueRun(services).run();
}

class QueueRun {
  readonly #services: QueueServices;
  readonly #startedAt: number;
  readonly #limit: SendLimit;
  readonly #requests: OpenRequests;
  readonly #ownReport: OwnReport;
  /** All that were running at the start, in the order of sending. They change with every result. */
  #campaigns: JobCampaign[] = [];
  #sent = 0;
  #troubles = 0;
  /** How often Firestore refused a request since "sending" was last saved in this campaign. */
  #refusals = 0;
  #isLimitReached = false;
  /** The owner chose another account during this run. */
  #isReplaced = false;
  /** There are too many open requests to know whom they concern. The next run applies more. */
  #isUnclear = false;
  #problem: Error | undefined;

  constructor(services: QueueServices) {
    this.#services = services;
    this.#startedAt = this.#now();
    this.#limit = new SendLimit(services);
    this.#requests = new OpenRequests(services);
    this.#ownReport = new OwnReport(services);
  }

  run(): { sent: number } {
    try {
      this.#work();
    } finally {
      this.#report();
    }
    if (this.#problem) throw this.#problem;
    return { sent: this.#sent };
  }

  #work(): void {
    // Blocking comes first, and also happens when no campaign is running.
    this.#attempt(() => applyRequests(this.#services.database, this.#services.clock));
    // This comes before the campaigns are read, because it can change them.
    for (const started of this.#attempt(() => this.#limit.listStarted()) ?? []) {
      this.#attempt(() => this.#closeStarted(started));
    }
    // This can change them too. It comes after closing, because it leaves everybody who is "sending".
    this.#attempt(() => eraseCustomers(this.#services.database, this.#services.clock));
    const campaigns = this.#find('campaigns', 'running', MAX_CAMPAIGNS)
      .flatMap((record) => this.#attempt(() => readCampaign(record)) ?? [])
      .sort((a, b) => a.confirmedAt.getTime() - b.confirmedAt.getTime());
    this.#campaigns = campaigns;
    // This comes first for all campaigns, because sending can end the run at any time. When it fails
    // for a campaign, the results of new emails could not be saved either, so none are sent.
    const healthy = campaigns.filter((campaign) => this.#attempt(() => this.#closeOld(campaign)));
    const tests = this.#attempt(() => findTests(this.#services.database)) ?? [];
    const waiting = this.#closeOldTests(tests);
    if (healthy.length > 0 || waiting.length > 0) this.#limit.open();
    // Before the first email of any kind, because that one removes an old limit from the report.
    if (!this.#limit.isReached()) this.#ownReport.look();
    for (const test of waiting) this.#attempt(() => this.#handleTest(test));
    for (const campaign of healthy) this.#attempt(() => this.#sendWaiting(campaign));
    if (tests.length > 0) this.#endTests();
  }

  /**
   * The same as closeOld(). Returns the tests that are waiting, oldest first. A problem with one test
   * does not stop the others, while a database that saves nothing at all ends the run here.
   */
  #closeOldTests(tests: StoredRecord[]): StoredRecord[] {
    const having = (status: string) => tests.filter(({ data }) => data['status'] === status);
    for (const test of having('sending')) {
      if (this.#isOld(test)) {
        this.#attempt(() => saveTestOutcome(this.#services.database, test, STOPPED));
      }
    }
    return having('waiting').sort((a, b) => requestedAt(a) - requestedAt(b));
  }

  #handleTest(test: StoredRecord): void {
    if (this.#isLimitReached || this.#limit.isFull()) saveDelay(this.#services.database, test);
    else if (!this.#isOver()) this.#sendTest(test);
  }

  /** The same steps as for a recipient. One that can never be sent gets a final status at once. */
  #sendTest(record: StoredRecord): void {
    const { database, clock, siteAddress, account } = this.#services;
    const fail = (reason: TestFailure) =>
      saveTestOutcome(database, record, { status: 'failed', reason });
    const test = readTestEmail(record);
    if (!test) return fail('cannot-be-built');
    const { path } = record;
    const { template, details, customer, pictureCount, attempts } = test;
    const pictures = pictureCount === 0 ? [] : readPictures(database, { path, pictureCount });
    if (!pictures) return fail('damaged-pictures');
    const built = buildEmail({ template, details, siteAddress, customer, pictures });
    if (built.status === 'refused') return fail('cannot-be-built');
    const email = { ...built.email, subject: `[Test] ${built.email.subject}` };
    // Read before checking and saving, as for a recipient.
    const sendingAt = clock.now();
    this.#ownReport.lookIfUnread();
    const check = checkBeforeTest(this.#services, email.to);
    if (check === 'not-approved') return fail(check);
    if (check === 'not-chosen') {
      this.#isReplaced = true;
      return;
    }
    const data = {
      ...{ status: 'sending', attempts: attempts + 1, sendingAt, senderId: account!.id },
      // An earlier run may have saved that it waits for the daily limit. That is over now.
      isDelayed: false,
    };
    const started = this.#limit.start(record, data, [approvalOf(email.to)], this.#ownReport);
    if (started.status !== 'started') return;
    const sending = { ...record, updateTime: started.updateTime };
    this.#handOver({ email, attempts, sendingAt, mayLeave: () => true }, (outcome) =>
      saveTestOutcome(database, sending, outcome, this.#isLimitReached),
    );
  }

  /**
   * Deletes the pictures of tests that have their final status, with one try for each in a run. It
   * comes after all emails, so a problem here never stops one. The next run tries again.
   */
  #endTests(): void {
    const { database } = this.#services;
    try {
      for (const test of findTests(database)) {
        if (this.#isLate()) return;
        this.#attempt(() => endTest(database, test));
      }
    } catch (error) {
      this.#problem ??= error as Error;
    }
  }

  /**
   * Comes last, so that the number of emails left is right, and nothing is sent after a problem here.
   * It never throws, because that would hide the problem that ended the run.
   */
  #report(): void {
    try {
      this.#ownReport.save(this.#limitReached());
    } catch (error) {
      this.#problem ??= error as Error;
    }
  }

  /** For the owner, who can then see when her campaigns continue. */
  #limitReached(): LimitReached | undefined {
    const until = this.#limit.reachedUntil(this.#isLimitReached);
    const queue = this.#campaigns
      // Those with a problem, and those that she stopped, use up nothing of the limit.
      .filter(({ counts, problem }) => remaining(counts) > 0 && problem === null)
      .filter(({ status }) => status === 'running')
      .map(({ path, counts }) => ({
        campaignId: path.slice(path.lastIndexOf('/') + 1),
        emails: remaining(counts),
      }));
    const { dailyLimit } = this.#limit;
    return until && queue.length > 0 ? { until, dailyLimit, queue } : undefined;
  }

  /** Makes everybody "uncertain" whose run stopped before it saved the result. */
  #closeOld(campaign: JobCampaign): true {
    for (const recipient of this.#find(`${campaign.path}/recipients`, 'sending', BATCH)) {
      if (this.#isOld(recipient)) {
        saveOutcome(this.#services, campaign, recipient, STOPPED);
      }
    }
    return true;
  }

  /** The same for one recipient, whose campaign can be paused or cancelled by now. */
  #closeStarted(started: StartedEmail): void {
    const { database } = this.#services;
    // Nearly always, her result is saved. Then this one read is all that it costs.
    const [recipient] = database.read([started.path]);
    if (recipient?.data['status'] === 'sending') {
      // Another run may be sending to her right now.
      if (!this.#isOld(recipient)) return;
      const [campaign] = database.read([campaignOf(started.path)]);
      if (!campaign) throw new JobError('damaged-campaign');
      saveOutcome(this.#services, readCounted(campaign), recipient, STOPPED);
    }
    this.#limit.forget(started);
  }

  #isOld = (sending: StoredRecord): boolean =>
    this.#now() - sendingSince(sending) > UNCERTAIN_AFTER;

  #sendWaiting(campaign: JobCampaign): void {
    /** They may still be waiting, but get no second turn in this run. */
    const held = new Set<string>();
    let pictures: TemplatePicture[] | undefined;
    let isMore = true;
    this.#refusals = 0;
    while (isMore && !this.#isOver()) {
      const limit = BATCH + held.size;
      const found = this.#find(`${campaign.path}/recipients`, 'waiting', limit);
      if (found.length === 0) return;
      // Once for all recipients, and before the first one, because it can take a while.
      pictures ??= picturesOf(this.#services.database, campaign);
      for (const recipient of found) {
        if (held.has(recipient.path)) continue;
        if (this.#isOver()) return;
        if (!this.#sendTo(campaign, recipient, pictures)) held.add(recipient.path);
        // She paused or cancelled it. The other campaigns still get their turn.
        if (campaign.status !== 'running') return;
        // Searching on would use up the free reads of the day without sending anything.
        if (this.#refusals >= MAX_TROUBLES) return;
      }
      isMore = found.length === limit;
    }
  }

  /** Returns whether her result is final. */
  #sendTo(
    campaign: JobCampaign,
    recipient: StoredRecord,
    pictures: readonly TemplatePicture[],
  ): boolean {
    const { database, clock, siteAddress, account } = this.#services;
    const { template, details } = campaign;
    const person = readRecipient(recipient);
    const built =
      person && buildEmail({ template, details, siteAddress, customer: person.customer, pictures });
    /**
     * She gets no email. This run may have read the campaign long ago, so it only counts while the
     * campaign is really running. Otherwise she stays as she is, and sendWaiting() ends here.
     */
    const decide = (outcome: Outcome): true => {
      saveOutcome(this.#services, campaign, recipient, outcome, ['running']);
      return true;
    };
    // An erased address cannot be built either, but only a campaign that is not running has one.
    if (built?.status !== 'built') return decide({ status: 'failed', reason: 'cannot-be-built' });
    const { attempts, customer } = person!;
    // Read before checking and saving, so that nobody can take this email for younger than it is.
    // LATEST_HAND_OVER then also limits how old the check can be when Gmail gets the email, even
    // when saving takes several tries.
    const sendingAt = clock.now();
    this.#ownReport.lookIfUnread();
    // This comes before the check. A request that is applied meanwhile is then found by the check.
    const isLooked = this.#attempt(() => this.#requests.look());
    if (isLooked === false) this.#isUnclear = true;
    // It is unclear whether she may get it, so she keeps waiting.
    if (!isLooked) return false;
    if (this.#requests.concerns(recipient.path.split('/').at(-1)!)) {
      // Only for the few who are concerned, so that her name does not stay when she was deleted too.
      const { path } = recipient;
      const isErased = this.#attempt(() => isDeleted(database, path, customer.linkCode));
      if (isErased === undefined) return false;
      return decide(isErased ? DELETED : { status: 'skipped', reason: 'unsubscribed' });
    }
    const check = this.#attempt(() => checkBeforeEmail(this.#services, recipient, customer));
    if (check?.status === 'not-chosen') this.#isReplaced = true;
    if (check?.status === 'not-running') campaign.status = check.status;
    // She keeps waiting.
    if (!check || check.status === 'not-chosen' || check.status === 'not-running') return false;
    if (check.status === 'blocked') {
      const { reason } = check;
      return decide(reason === 'customer-deleted' ? DELETED : { status: 'skipped', reason });
    }
    // The check allows nobody without an own account.
    const senderId = account!.id;
    const data = { status: 'sending', attempts: attempts + 1, sendingAt, senderId };
    // Most errors end the run here. If "sending" was saved after all, she becomes "uncertain" later.
    const started = this.#attempt(() => this.#limit.start(recipient, data, [], this.#ownReport));
    if (started) this.#refusals = 0;
    // Without this, another run may be sending to her right now.
    if (started?.status !== 'started') return false;
    const sending = { path: recipient.path, updateTime: started.updateTime };
    const mayLeave = () => {
      const isStopped = !isRunning(database.read([campaign.path])[0]);
      if (isStopped) campaign.status = 'not-running';
      return !isStopped;
    };
    return this.#handOver({ email: built.email, attempts, sendingAt, mayLeave }, (outcome) => {
      saveOutcome(this.#services, campaign, sending, outcome);
      this.#limit.forget(recipient);
    });
  }

  /** Returns whether the result is final. `save` must save it for the record that was started. */
  #handOver(
    { email, attempts, sendingAt, mayLeave }: StartedMessage,
    save: (outcome: SentOutcome) => void,
  ): boolean {
    /** Certainly not sent, and not her fault. */
    const undo = () => {
      save({ status: 'waiting', attempts });
      this.#limit.giveBack();
    };
    let isStopped: boolean;
    try {
      isStopped = !mayLeave();
    } catch (error) {
      undo();
      throw error;
    }
    // This comes after the question, because the answer can take a while.
    const isLate = this.#now() - sendingAt.getTime() >= LATEST_HAND_OVER;
    const result = isStopped || isLate ? 'not-sent' : handOver(this.#services.gmail, email);
    if (result === 'sent') this.#sent += 1;
    if (result === 'limit-reached') this.#isLimitReached = true;
    if (result === 'not-sent' || result === 'limit-reached') {
      undo();
      return false;
    }
    this.#limit.settle();
    this.#troubles = result === 'temporary' || result === 'uncertain' ? this.#troubles + 1 : 0;
    const isAgain = result === 'temporary' && attempts + 1 < MAX_ATTEMPTS;
    save(isAgain ? { status: 'waiting' } : OUTCOMES[result]);
    return !isAgain;
  }

  /** Returns nothing when there is a problem that concerns only this campaign or recipient. */
  #attempt<T>(work: () => T): T | undefined {
    try {
      return work();
    } catch (error) {
      if (!(error instanceof JobError && LOCAL_PROBLEMS.includes(error.problem))) throw error;
      this.#problem ??= error;
      if (error.problem === 'refused-request') this.#refusals += 1;
      return undefined;
    }
  }

  #find(collection: string, status: string, limit: number): StoredRecord[] {
    return this.#services.database.find({ collection, field: 'status', is: status, limit });
  }

  #isOver(): boolean {
    const isFull = this.#isLimitReached || this.#limit.isReached();
    const isStopped = this.#isUnclear || this.#isReplaced;
    return this.#isLate() || isFull || isStopped || this.#troubles >= MAX_TROUBLES;
  }

  #isLate = (): boolean => this.#now() - this.#startedAt >= LAST_START;

  #now(): number {
    return this.#services.clock.now().getTime();
  }
}

/** A damaged time must not keep her "sending" for ever. The database knows the time of the change. */
const sendingSince = ({ data: { sendingAt }, updateTime }: StoredRecord): number =>
  sendingAt instanceof Date ? sendingAt.getTime() : Date.parse(updateTime);

/** A damaged test comes first, and gets its final status. */
const requestedAt = ({ data }: StoredRecord): number =>
  data['requestedAt'] instanceof Date ? data['requestedAt'].getTime() : 0;
