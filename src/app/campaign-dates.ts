/** When a campaign was confirmed and finished. A date that was not saved is never made up. */
import type { ConfirmedCampaign } from '../modules/campaigns/campaigns.ts';

/** A damaged entry gets the time 0. */
const timeText = (date: Date): string =>
  date.getTime() === 0
    ? 'Unknown date'
    : date.toLocaleString('en-US', { dateStyle: 'full', timeStyle: 'short' });

export const confirmedText = ({
  confirmedAt,
  confirmedBy,
}: Pick<ConfirmedCampaign, 'confirmedAt' | 'confirmedBy'>): string =>
  `${timeText(confirmedAt)} by ${confirmedBy || 'an unknown address'}`;

export function finishText({
  status,
  finishedAt,
}: Pick<ConfirmedCampaign, 'status' | 'finishedAt'>): string {
  if (status === 'cancelled') return 'None, because the campaign was cancelled';
  if (status !== 'finished') return 'Not finished yet';
  return finishedAt ? timeText(finishedAt) : 'Unknown, because it was not saved';
}
