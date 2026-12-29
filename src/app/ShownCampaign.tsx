/** Shows a campaign that is no longer a draft. She can look at it, but not change it. */
import {
  isConfirmed,
  type Campaign,
  type CampaignProblem,
  type ConfirmedCampaign,
  type LockedCampaign,
} from '../modules/campaigns/campaigns.ts';
import { remaining } from '../modules/campaigns/counts.ts';
import { campaignName } from '../modules/campaigns/drafts.ts';

const LIST = '#/campaigns';

export const STATUS_NAMES: Record<Campaign['status'], string> = {
  draft: 'Draft',
  preparing: 'Being prepared',
  running: 'Sending',
  finished: 'Finished',
};

const PROBLEMS: Record<CampaignProblem, string> = {
  'damaged-pictures':
    'Sending has stopped, because a picture of this campaign is missing or damaged. Nobody gets the email without its pictures, so the remaining customers keep waiting. Ask the person who set up this tool for help.',
};

/** Such as "3 waiting",or "2 sent" when nobody is waiting any more. */
export const progressText = ({ status, counts }: ConfirmedCampaign): string =>
  status === 'finished'
    ? `${counts.sent.toLocaleString('en-US')} sent`
    : `${remaining(counts).toLocaleString('en-US')} waiting`;

interface Props {
  /** Missing when there is no such campaign. */
  campaign: LockedCampaign | undefined;
  /** Reads the campaign again. */
  onCheck: () => void;
}

function MissingDraft() {
  return (
    <>
      <p>This campaign draft does not exist.</p>
      <p>
        <a href={LIST}>Back to Campaigns</a>
      </p>
    </>
  );
}

export function ShownCampaign({ campaign, onCheck }: Props) {
  if (!campaign) return <MissingDraft />;
  return (
    <>
      <h2>{campaignName(campaign)}</h2>
      {isConfirmed(campaign) ? <Confirmed campaign={campaign} /> : <Preparing onCheck={onCheck} />}
      <p>
        <a href={LIST}>Back to Campaigns</a>
      </p>
    </>
  );
}

function Confirmed({ campaign }: { campaign: ConfirmedCampaign }) {
  const { counts, subject, confirmedAt, confirmedBy, problem, status } = campaign;
  return (
    <>
      {problem && status === 'running' && (
        <p role="alert" className="error">
          {PROBLEMS[problem]}
        </p>
      )}
      <dl aria-label="Campaign">
        <dt>Status</dt>
        <dd>{STATUS_NAMES[campaign.status]}</dd>
        <dt>Emails</dt>
        <dd>
          {progressText(campaign)} of {counts.total.toLocaleString('en-US')}
        </dd>
        <dt>Subject</dt>
        <dd>{subject}</dd>
        <dt>Confirmed</dt>
        <dd>
          {confirmedAt.toLocaleString('en-US', { dateStyle: 'full', timeStyle: 'short' })} by{' '}
          {confirmedBy}
        </dd>
      </dl>
      <p>The email and its recipients stay as you confirmed them. They cannot be changed.</p>
    </>
  );
}

function Preparing({ onCheck }: { onCheck: () => void }) {
  return (
    <>
      <p>
        {/* Another device can finish while this page stays open, so this is only about the past. */}
        {STATUS_NAMES.preparing} when this page last checked. The email and its recipients were
        being saved, perhaps on another device, and nothing had been sent yet. Press “Check again”
        to see the status now.
      </p>
      <p>
        If this stopped, the campaign becomes a draft again after 5 minutes, or tomorrow if today’s
        free limit is used up.
      </p>
      <button type="button" onClick={onCheck}>
        Check again
      </button>
    </>
  );
}
