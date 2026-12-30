/** Shows a campaign that is no longer a draft. She can look at it, but not change it. */
import { useCallback } from 'react';
import {
  isConfirmed,
  type Campaign,
  type CampaignProblem,
  type ConfirmedCampaign,
  type LockedCampaign,
} from '../modules/campaigns/campaigns.ts';
import { remaining } from '../modules/campaigns/counts.ts';
import { campaignName } from '../modules/campaigns/drafts.ts';
import {
  endingOf,
  hasDamagedCounts,
  wasNeverConfirmed,
  type ProgressServices,
} from '../modules/campaigns/progress.ts';
import type { Watcher } from '../shared/watcher.ts';
import { confirmedText, finishText } from './campaign-dates.ts';
import { CampaignControls } from './CampaignControls.tsx';
import { CampaignProgress } from './CampaignProgress.tsx';
import { ENDINGS } from './outcome-texts.ts';
import { SendingPause } from './SendingPause.tsx';
import { SentEmail } from './SentEmail.tsx';
import { useWatch } from './use-watch.ts';
import { Waiting } from './Waiting.tsx';

const LIST = '#/campaigns';

export const STATUS_NAMES: Record<Campaign['status'], string> = {
  draft: 'Draft',
  preparing: 'Being prepared',
  running: 'Sending',
  paused: 'Paused',
  cancelled: 'Cancelled',
  finished: 'Finished',
};

const PROBLEMS: Record<CampaignProblem, string> = {
  'damaged-pictures':
    'Sending has stopped, because a picture of this campaign is missing or damaged. Nobody gets the email without its pictures, so the remaining customers keep waiting. Ask the person who set up this tool for help.',
};

/** The same for a paused campaign, which can be old news. Resuming tries again. */
const PAUSED_PROBLEMS: Record<CampaignProblem, string> = {
  'damaged-pictures':
    'A picture of this campaign was missing or damaged when the Email Console last tried to send it. Nobody gets the email without its pictures, so resuming does not help until this is solved. Ask the person who set up this tool for help.',
};

/** Such as "3 waiting", or "2 sent" when nobody will get it any more. */
export const progressText = ({ status, counts }: ConfirmedCampaign): string =>
  status === 'finished' || status === 'cancelled'
    ? `${counts.sent.toLocaleString('en-US')} sent`
    : `${remaining(counts).toLocaleString('en-US')} waiting`;

interface Props {
  services: ProgressServices;
  /** Missing when there is no such campaign. */
  campaign: LockedCampaign | undefined;
  /** Reads the campaign again. */
  onCheck: () => void;
}

/** Nobody knows whether it was a draft or a confirmed campaign. */
function MissingCampaign() {
  return (
    <>
      <p>This campaign does not exist.</p>
      <p>
        <a href={LIST}>Back to Campaigns</a>
      </p>
    </>
  );
}

export function ShownCampaign({ services, campaign, onCheck }: Props) {
  if (!campaign) return <MissingCampaign />;
  return (
    <>
      <h2>{campaignName(campaign)}</h2>
      {isConfirmed(campaign) ? (
        <FollowedCampaign services={services} loaded={campaign} onCheck={onCheck} />
      ) : (
        <Preparing onCheck={onCheck} />
      )}
      <p>
        <a href={LIST}>Back to Campaigns</a>
      </p>
    </>
  );
}

interface FollowedProps {
  services: ProgressServices;
  /** As the page just read it. */
  loaded: ConfirmedCampaign;
  onCheck: () => void;
}

/** Shows each change of the campaign while the page is open. */
function FollowedCampaign({ services, loaded, onCheck }: FollowedProps) {
  const { campaigns } = services;
  const { id } = loaded;
  const { outcome } = useWatch(
    useCallback(
      (watcher: Watcher<Campaign | undefined>) => campaigns.watchCampaign(id, watcher),
      [campaigns, id],
    ),
  );
  // Reads the page again, because `loaded` would be out of date.
  if (outcome.status === 'failed') return <Waiting outcome={outcome} retry={onCheck} />;
  const campaign = outcome.status === 'done' ? outcome.value : loaded;
  if (!campaign || !isConfirmed(campaign)) {
    return (
      <>
        <p role="alert" className="error">
          The status of this campaign has changed. Press “Check again” to see it as it is now.
        </p>
        <button type="button" onClick={onCheck}>
          Check again
        </button>
      </>
    );
  }
  return (
    <>
      {outcome.status === 'done' && !outcome.isLive && (
        <p role="status" className="warning">
          The Email Console cannot be reached right now, so this page may be out of date. It
          continues by itself when the connection is back. If your internet connection works,
          today’s free limit may be used up.
        </p>
      )}
      <Confirmed services={services} campaign={campaign} />
    </>
  );
}

interface ConfirmedProps {
  services: ProgressServices;
  campaign: ConfirmedCampaign;
}

function Confirmed({ services, campaign }: ConfirmedProps) {
  const { counts, subject, problem, status } = campaign;
  const isDamaged = hasDamagedCounts(campaign);
  return (
    <>
      {isDamaged && (
        <p role="alert" className="error">
          The saved numbers of this campaign are damaged, so what you see here can be wrong. Ask the
          person who set up this tool for help.
        </p>
      )}
      {status === 'finished' && !isDamaged && <p>{ENDINGS[endingOf(counts)]}</p>}
      {status === 'running' && !isDamaged && (
        <SendingPause services={services} campaign={campaign} />
      )}
      {problem && (status === 'running' || status === 'paused') && (
        <p role="alert" className="error">
          {(status === 'running' ? PROBLEMS : PAUSED_PROBLEMS)[problem]}
        </p>
      )}
      <CampaignControls store={services.campaigns} campaign={campaign} isDamaged={isDamaged} />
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
        <dd>{confirmedText(campaign)}</dd>
        {status === 'finished' && (
          <>
            <dt>Finish date</dt>
            <dd>{finishText(campaign)}</dd>
          </>
        )}
      </dl>
      <CampaignProgress store={services.campaigns} campaign={campaign} />
      {wasNeverConfirmed(campaign) ? (
        <p>
          This campaign comes from a backup that was made while the campaign was still being
          prepared. So its email is not known here. If you sent the campaign after that backup, this
          page does not know it.
        </p>
      ) : (
        <>
          <p>The email and its recipients stay as you confirmed them. They cannot be changed.</p>
          <SentEmail store={services.campaigns} campaign={campaign} />
        </>
      )}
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
