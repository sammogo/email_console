/** Saves what became of a recipient, exactly once and always together with the campaign's counts. */
import type { Clock } from '../../shared/clock.ts';
import { remaining, type CampaignCounts } from '../campaigns/counts.ts';
import { readCounted, type CountedCampaign, type HeldRecord } from './job-campaign.ts';
import type { JobDatabase, RecordChange } from './job-database.ts';
import { JobError } from './job-problem.ts';
import type { OutcomeReasons } from './outcome-reason.ts';

export type Outcome =
  /** She gets another turn. `attempts` is only there when it must change. */
  | { status: 'waiting'; attempts?: number }
  | { status: 'sent' }
  | { status: 'skipped'; reason: OutcomeReasons['skipped'] }
  | { status: 'failed'; reason: OutcomeReasons['failed'] }
  | { status: 'uncertain'; reason: OutcomeReasons['uncertain'] };

/** Another run can change the same counts all the time, so the first tries may fail. */
export const SAVE_TRIES = 10;

/**
 * `recipient` is the record as this run read or saved it. When it was changed since then, either
 * this outcome is already saved or another run decided, and nothing more is saved. That is why
 * trying again after a lost answer never counts twice.
 *
 * The step that saves the last outcome also finishes the campaign, even when it was just paused. So a
 * campaign is finished exactly when nobody is "waiting" or "sending", also when two runs end at the
 * same moment. The one exception is a cancelled campaign, which stays cancelled. `finishedAt` is saved
 * only in that same step, so a campaign has it exactly once.
 */
export function saveOutcome(
  { database, clock }: { database: JobDatabase; clock: Clock },
  campaign: CountedCampaign,
  recipient: HeldRecord,
  outcome: Outcome,
): void {
  let problem: unknown;
  for (let tries = 0; tries < SAVE_TRIES; tries++) {
    try {
      if (tries > 0 && !isUnchanged(database, campaign, recipient)) return;
      const counts = countWith(campaign.counts, outcome);
      const changes = changesFor(campaign, recipient, outcome, counts, clock.now());
      const result = database.save(changes);
      if (result.status === 'saved') {
        campaign.counts = counts;
        // There is no second time when only the recipient was saved.
        campaign.updateTime = result.updateTimes[1] ?? campaign.updateTime;
        return;
      }
      problem = new JobError('result-not-saved');
    } catch (error) {
      problem = error;
    }
  }
  throw problem;
}

const countWith = (counts: CampaignCounts, { status }: Outcome): CampaignCounts =>
  status === 'waiting' ? counts : { ...counts, [status]: counts[status] + 1 };

function changesFor(
  { path, updateTime, status }: CountedCampaign,
  recipient: HeldRecord,
  outcome: Outcome,
  counts: CampaignCounts,
  now: Date,
): RecordChange[] {
  const change = { path: recipient.path, updateTime: recipient.updateTime, data: { ...outcome } };
  if (outcome.status === 'waiting') return [change];
  const isFinished = remaining(counts) === 0 && status !== 'cancelled';
  const finish = { status: 'finished', finishedAt: now };
  const data = { counts: { ...counts }, ...(isFinished && finish) };
  return [change, { path, updateTime, data }];
}

/** Also brings the campaign up to date. */
function isUnchanged(
  database: JobDatabase,
  campaign: CountedCampaign,
  recipient: HeldRecord,
): boolean {
  const [person, current] = database.read([recipient.path, campaign.path]);
  if (!current) throw new JobError('damaged-campaign');
  Object.assign(campaign, readCounted(current));
  return person?.updateTime === recipient.updateTime;
}
