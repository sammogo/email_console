/** What the page of a confirmed campaign may say. It must never claim more than is known. */
import type { Clock } from '../../shared/clock.ts';
import { estimateFinish, type DailyLimitStore } from '../sending/daily-limit.ts';
import { checkSending, type Sender, type SenderStore } from '../sending/sending-account.ts';
import type { ConfirmedCampaign, StatusStore } from './campaigns.ts';
import { remaining, type CampaignCounts } from './counts.ts';

export interface ProgressServices {
  campaigns: StatusStore;
  senders: SenderStore;
  dailyLimit: DailyLimitStore;
  clock: Clock;
}

/** Why no emails are being sent at the moment. */
export type SendingPause =
  | { kind: 'stopped'; reason: string; nextStep: string }
  | {
      kind: 'limit-reached';
      /** By then at the latest, sending continues. */
      until: Date;
      /** When the job last ran and reported this. */
      reportedAt: Date;
      /** The daily limit at that time, if it is known. */
      dailyLimit: number | undefined;
      /** How many emails of other campaigns are sent before this one. */
      waitingFirst: number;
    };

/**
 * Only for a running campaign. `sender` is the chosen account, if it is connected. Returns nothing
 * when nothing is known.
 */
export function checkPause(
  campaign: Pick<ConfirmedCampaign, 'id' | 'problem' | 'counts'>,
  { chosenId, sender }: { chosenId: string | undefined; sender: Sender | undefined },
  now: Date,
): SendingPause | undefined {
  const check = checkSending(sender ? [sender] : [], chosenId, now);
  if (check.status !== 'ready') {
    return { kind: 'stopped', reason: check.reason, nextStep: check.nextStep };
  }
  const limit = check.sender.limitReached;
  // A campaign with a problem does not continue by itself.
  if (!limit || limit.until <= now || campaign.problem) return undefined;
  const place = limit.queue.findIndex(({ campaignId }) => campaignId === campaign.id);
  const reported = limit.queue[place];
  // Its numbers changed after the report, so a run is sending again.
  if (reported && reported.emails !== remaining(campaign.counts)) return undefined;
  // It was confirmed or resumed after the last run when it is not there. Then all others may come
  // first.
  const before = place < 0 ? limit.queue : limit.queue.slice(0, place);
  const waitingFirst = before.reduce((sum, { emails }) => sum + emails, 0);
  return {
    kind: 'limit-reached',
    until: limit.until,
    // An account without this time is not responding.
    reportedAt: check.sender.lastRunAt!,
    dailyLimit: limit.dailyLimit,
    waitingFirst,
  };
}

/**
 * The new estimate, counted from the day on which sending continues. The campaign must still have
 * emails to send.
 */
export const finishAfterPause = (
  {
    until,
    waitingFirst,
  }: Pick<Extract<SendingPause, { kind: 'limit-reached' }>, 'until' | 'waitingFirst'>,
  counts: CampaignCounts,
  dailyLimit: number,
): Date =>
  estimateFinish({ emails: remaining(counts), waitingFirst, limit: dailyLimit, now: until })!;

export type Ending =
  | 'all-sent'
  /** Everybody got it, except those who were left out on purpose. */
  | 'some-skipped'
  /** Somebody did not get it, or perhaps did not. */
  | 'with-problems'
  /** Certainly nobody got it. */
  | 'none-sent'
  /** Nobody certainly got it, but somebody perhaps did. */
  | 'none-certain';

/** How a finished campaign ended. Only "all-sent" is a complete success. */
export function endingOf({ total, sent, failed, uncertain }: CampaignCounts): Ending {
  if (sent === 0) return uncertain > 0 ? 'none-certain' : 'none-sent';
  if (failed + uncertain > 0) return 'with-problems';
  return sent === total ? 'all-sent' : 'some-skipped';
}

/**
 * It was still "preparing" when a backup was made, and a restore brought it back. Nobody confirmed it
 * before the backup, and nobody knows what happened to it afterwards.
 */
export const wasNeverConfirmed = ({
  status,
  confirmedBy,
}: Pick<ConfirmedCampaign, 'status' | 'confirmedBy'>): boolean =>
  status === 'cancelled' && confirmedBy === '';

/** A missing number is read as 0, and must not look like "nothing was sent". */
export function hasDamagedCounts(campaign: ConfirmedCampaign): boolean {
  const { status, counts } = campaign;
  const left = remaining(counts);
  // Perhaps none of its recipients were saved before the backup.
  if (wasNeverConfirmed(campaign) && counts.total === 0) return false;
  if (counts.total <= 0 || left < 0) return true;
  // The last email can leave while she cancels, so then both are possible.
  if (status === 'cancelled') return false;
  // The step that saves the last result also finishes the campaign, even a paused one.
  return (status === 'finished') !== (left === 0);
}
