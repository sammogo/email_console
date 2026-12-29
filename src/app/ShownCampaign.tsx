/** Shows a campaign that is no longer a draft. She can look at it, but not change it. */
import type {
  Campaign,
  ConfirmedCampaign,
  LockedCampaign,
} from '../modules/campaigns/campaigns.ts';
import { remaining } from '../modules/campaigns/counts.ts';
import { campaignName } from '../modules/campaigns/drafts.ts';

const LIST = '#/campaigns';

export const STATUS_NAMES: Record<Campaign['status'], string> = {
  draft: 'Draft',
  preparing: 'Being prepared',
  running: 'Sending',
};

export const waitingText = ({ counts }: Pick<ConfirmedCampaign, 'counts'>): string =>
  `${remaining(counts).toLocaleString('en-US')} waiting`;

interface Props {
  /** Missing when there is no such campaign. */
  campaign: LockedCampaign | undefined;
  /** Reads the campaign again. */
  onCheck: () => void;
}

export function MissingDraft() {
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
      {campaign.status === 'running' ? (
        <Confirmed campaign={campaign} />
      ) : (
        <Preparing onCheck={onCheck} />
      )}
      <p>
        <a href={LIST}>Back to Campaigns</a>
      </p>
    </>
  );
}

function Confirmed({ campaign }: { campaign: ConfirmedCampaign }) {
  const { counts, subject, confirmedAt, confirmedBy } = campaign;
  return (
    <>
      <dl aria-label="Campaign">
        <dt>Status</dt>
        <dd>{STATUS_NAMES.running}</dd>
        <dt>Emails</dt>
        <dd>
          {waitingText(campaign)} of {counts.total.toLocaleString('en-US')}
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
        {STATUS_NAMES.preparing}. The email and its recipients are being saved, perhaps on another
        device. Nothing is sent before this is finished.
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
