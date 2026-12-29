/**
 * Sends the waiting emails of all running campaigns, each at most once.
 *
 * For every recipient, the order is: save "sending", hand the email to Gmail, save the result. Two
 * runs can work at the same time in different Google accounts, without a shared lock. Only the one
 * whose "sending" was certainly saved may send. When a run stops after that, nobody can know whether
 * Gmail has the email, so a later run makes the recipient "uncertain" and never sends to her again.
 */
import type { Clock } from '../../shared/clock.ts';
import type { TemplatePicture } from '../templates/pictures.ts';
import { buildEmail } from './build-email.ts';
import { picturesOf } from './campaign-pictures.ts';
import type { EmailMessage, EmailSender } from './email-sender.ts';
import { handOver } from './hand-over.ts';
import { readCampaign, readRecipient, type HeldRecord, type JobCampaign } from './job-campaign.ts';
import type { JobDatabase, StoredRecord } from './job-database.ts';
import { JobError, type JobProblem } from './job-problem.ts';
import { saveOutcome } from './save-outcome.ts';
import { SendLimit } from './send-limit.ts';

export interface QueueServices {
  database: JobDatabase;
  gmail: EmailSender;
  /** Every copy of the job runs on Google's servers, so all copies have the same time. */
  clock: Clock;
  siteAddress: string;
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

/** These concern only one campaign or recipient. Any other problem ends the whole run. */
const LOCAL_PROBLEMS: JobProblem[] = [
  'refused-request',
  'result-not-saved',
  'damaged-campaign',
  'damaged-pictures',
];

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
  #sent = 0;
  #troubles = 0;
  /** How often in a row Firestore refused to save "sending" in the current campaign. */
  #refusals = 0;
  #isLimitReached = false;
  #problem: JobError | undefined;

  constructor(services: QueueServices) {
    this.#services = services;
    this.#startedAt = this.#now();
    this.#limit = new SendLimit(services);
  }

  run(): { sent: number } {
    const campaigns = this.#find('campaigns', 'running', MAX_CAMPAIGNS)
      .flatMap((record) => this.#attempt(() => readCampaign(record)) ?? [])
      .sort((a, b) => a.confirmedAt.getTime() - b.confirmedAt.getTime());
    // This comes first for all campaigns, because sending can end the run at any time. When it fails
    // for a campaign, the results of new emails could not be saved either, so none are sent.
    const healthy = campaigns.filter((campaign) => this.#attempt(() => this.#closeOld(campaign)));
    if (healthy.length > 0) this.#limit.open();
    for (const campaign of healthy) this.#attempt(() => this.#sendWaiting(campaign));
    if (this.#problem) throw this.#problem;
    return { sent: this.#sent };
  }

  /** Makes everybody "uncertain" whose run stopped before it saved the result. */
  #closeOld(campaign: JobCampaign): true {
    for (const recipient of this.#find(`${campaign.path}/recipients`, 'sending', BATCH)) {
      if (this.#now() - sendingSince(recipient) > UNCERTAIN_AFTER) {
        saveOutcome(this.#services.database, campaign, recipient, { status: 'uncertain' });
      }
    }
    return true;
  }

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
    const { database, siteAddress } = this.#services;
    const { template, details } = campaign;
    const person = readRecipient(recipient);
    const built =
      person && buildEmail({ template, details, siteAddress, customer: person.customer, pictures });
    if (built?.status !== 'built') {
      saveOutcome(database, campaign, recipient, { status: 'failed' });
      return true;
    }
    const { attempts } = person!;
    const data = { status: 'sending', attempts: attempts + 1 };
    // Most errors end the run here. If "sending" was saved after all, she becomes "uncertain" later.
    const started = this.#attempt(() => this.#limit.start(recipient, data));
    this.#refusals = started ? 0 : this.#refusals + 1;
    // Without this, another run may be sending to her right now.
    if (started?.status !== 'started') return false;
    const { updateTime, sendingAt } = started;
    const sending = { path: recipient.path, updateTime };
    return this.#handOver(campaign, sending, { email: built.email, attempts, sendingAt });
  }

  #handOver(
    campaign: JobCampaign,
    recipient: HeldRecord,
    { email, attempts, sendingAt }: { email: EmailMessage; attempts: number; sendingAt: Date },
  ): boolean {
    const { database, gmail } = this.#services;
    const isLate = this.#now() - sendingAt.getTime() >= LATEST_HAND_OVER;
    const result = isLate ? 'too-late' : handOver(gmail, email);
    if (result === 'sent') this.#sent += 1;
    if (result === 'limit-reached') this.#isLimitReached = true;
    if (result === 'too-late' || result === 'limit-reached') {
      // Certainly not sent, and not her fault.
      saveOutcome(database, campaign, recipient, { status: 'waiting', attempts });
      this.#limit.giveBack();
      return false;
    }
    this.#limit.settle();
    this.#troubles = result === 'temporary' || result === 'uncertain' ? this.#troubles + 1 : 0;
    const isAgain = result === 'temporary' && attempts + 1 < MAX_ATTEMPTS;
    const status = isAgain ? 'waiting' : result === 'temporary' ? 'failed' : result;
    saveOutcome(database, campaign, recipient, { status });
    return !isAgain;
  }

  /** Returns nothing when there is a problem that concerns only this campaign or recipient. */
  #attempt<T>(work: () => T): T | undefined {
    try {
      return work();
    } catch (error) {
      if (!(error instanceof JobError && LOCAL_PROBLEMS.includes(error.problem))) throw error;
      this.#problem ??= error;
      return undefined;
    }
  }

  #find(collection: string, status: string, limit: number): StoredRecord[] {
    return this.#services.database.find({ collection, field: 'status', is: status, limit });
  }

  #isOver(): boolean {
    const isLate = this.#now() - this.#startedAt >= LAST_START;
    const isFull = this.#isLimitReached || this.#limit.isReached();
    return isLate || isFull || this.#troubles >= MAX_TROUBLES;
  }

  #now(): number {
    return this.#services.clock.now().getTime();
  }
}

/** A damaged time must not keep her "sending" for ever. The database knows the time of the change. */
const sendingSince = ({ data: { sendingAt }, updateTime }: StoredRecord): number =>
  sendingAt instanceof Date ? sendingAt.getTime() : Date.parse(updateTime);
