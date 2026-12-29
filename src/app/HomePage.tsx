import { useCallback } from 'react';
import { remaining, type CampaignCounts } from '../modules/campaigns/counts.ts';
import { campaignName } from '../modules/campaigns/drafts.ts';
import {
  loadHome,
  type Finish,
  type Home,
  type HomeServices,
  type LastCampaign,
  type StepName,
} from '../modules/campaigns/home.ts';
import type { SendingCheck } from '../modules/sending/sending-account.ts';
import { STATUS_NAMES } from './ShownCampaign.tsx';
import { useTask } from './use-task.ts';
import { Waiting } from './Waiting.tsx';

const SETTINGS = '#/settings';
const CAMPAIGNS = '#/campaigns';

const STEPS: Record<StepName, { label: string; address: string }> = {
  details: { label: 'Enter business details', address: SETTINGS },
  // From there, she can add one customer or import a file.
  customers: { label: 'Add customers', address: '#/customers' },
  template: { label: 'Create a template', address: '#/templates' },
  sender: { label: 'Choose the sending account', address: SETTINGS },
  // It also lists a campaign that she has already started.
  campaign: { label: 'Send a campaign', address: CAMPAIGNS },
};

/** The steps to the first campaign, and after that the current campaign. */
export function HomePage({ services }: { services: HomeServices }) {
  const { outcome, retry } = useTask(useCallback(() => loadHome(services), [services]));
  if (outcome.status !== 'done') return <Waiting outcome={outcome} retry={retry} />;
  const home = outcome.value;
  switch (home.kind) {
    case 'steps':
      return <NextSteps {...home} />;
    case 'current':
      return <Current {...home} />;
    case 'last':
      return <Last campaign={home.campaign} />;
  }
}

function NextSteps({ steps, next, sending }: Extract<Home, { kind: 'steps' }>) {
  return (
    <>
      <p>Follow these steps to send your first campaign.</p>
      <ol className="list progress" aria-label="Next steps">
        {steps.map(({ name, isDone }) => (
          <li key={name} aria-current={name === next ? 'step' : undefined}>
            <a href={STEPS[name].address}>{STEPS[name].label}</a>
            {isDone && <div>✓ Done</div>}
            {name === next && (
              <div>
                <strong>Next</strong>
              </div>
            )}
            {name === 'sender' && <SenderNote sending={sending} isNext={name === next} />}
          </li>
        ))}
      </ol>
    </>
  );
}

function SenderNote({ sending, isNext }: { sending: SendingCheck; isNext: boolean }) {
  if (sending.status === 'ready') return null;
  if (sending.status === 'none-chosen') {
    // Without a chosen account, Settings does not give this advice.
    return isNext ? (
      <p>
        If every account in Settings says “Not responding”, check first that the date and time on
        this device are right.
      </p>
    ) : null;
  }
  return (
    <p className="warning">
      {sending.reason} {sending.nextStep}
    </p>
  );
}

const number = (value: number) => value.toLocaleString('en-US');

function progressOf(counts: CampaignCounts): string {
  const { total, sent } = counts;
  const others = (['failed', 'uncertain', 'skipped'] as const)
    .filter((name) => counts[name] > 0)
    .map((name) => `, ${number(counts[name])} ${name}`);
  return `${number(sent)} of ${number(total)} sent${others.join('')}`;
}

function Current({ campaigns, isMore, sending, checkedAt }: Extract<Home, { kind: 'current' }>) {
  // Paused campaigns do not wait for the account.
  const isSending = campaigns.some(({ isPaused }) => !isPaused);
  return (
    <>
      <h2>{campaigns.length === 1 ? 'Current campaign' : 'Current campaigns'}</h2>
      {isSending && sending.status !== 'ready' && (
        <p role="alert" className="error">
          Sending has stopped. {sending.reason} {sending.nextStep}{' '}
          <a href={SETTINGS}>Sending account in Settings</a>
        </p>
      )}
      <ul className="list progress" aria-label="Current campaigns">
        {campaigns.map((campaign) => (
          <li key={campaign.id}>
            <a href={`${CAMPAIGNS}/${campaign.id}`}>{campaignName(campaign)}</a>
            {campaign.isPaused && <div>{STATUS_NAMES.paused}</div>}
            <div>
              {progressOf(campaign.counts)}, {number(remaining(campaign.counts))} waiting
            </div>
            <ExpectedFinish finish={campaign.finish} />
          </li>
        ))}
      </ul>
      {isMore && (
        <p>
          There can be more campaigns. <a href={CAMPAIGNS}>See all campaigns</a>
        </p>
      )}
      <p>
        These numbers are from{' '}
        {checkedAt.toLocaleString('en-US', { dateStyle: 'long', timeStyle: 'short' })}. Open a
        campaign to follow it.
      </p>
      <NewCampaign />
    </>
  );
}

const NO_DATE: Record<Exclude<Finish['kind'], 'expected'>, string> = {
  // A run can be sending one email at the moment when she pauses it.
  paused:
    'This campaign waits until you resume it. If an email was just being sent when you paused, that one can still arrive.',
  stopped: 'There is no expected finish date while sending is stopped.',
  problem:
    'This campaign has a problem, so its remaining emails are not being sent. Open it to see what to do.',
  damaged: 'The saved numbers of this campaign are damaged. Open it to see what to do.',
  'too-many':
    'There is no expected finish date, because too many campaigns are being sent at the same time.',
};

function ExpectedFinish({ finish }: { finish: Finish }) {
  if (finish.kind !== 'expected') return <p>{NO_DATE[finish.kind]}</p>;
  const { date, dailyLimit, isLimitReached } = finish;
  return (
    <>
      {isLimitReached && (
        <p className="warning">
          The daily limit is reached, so no emails are being sent right now. Sending continues by
          itself within 24 hours.
        </p>
      )}
      <p>
        Expected finish: {date.toLocaleDateString('en-US', { dateStyle: 'full' })}. This is an
        estimate, with at most {number(dailyLimit)} {dailyLimit === 1 ? 'email' : 'emails'} per day.
      </p>
    </>
  );
}

function Last({ campaign }: { campaign: LastCampaign }) {
  const { id, status, counts } = campaign;
  // A status that this version does not know has no name here.
  const statusName = new Map(Object.entries(STATUS_NAMES)).get(status);
  return (
    <>
      {/* Not that nothing is sent, because one email can still leave right after she cancels. */}
      <p>You have no current campaign.</p>
      <h2>Last campaign</h2>
      <ul className="list progress" aria-label="Last campaign">
        <li>
          <a href={`${CAMPAIGNS}/${id}`}>{campaignName(campaign)}</a>
          {statusName && <div>{statusName}</div>}
          <div>{progressOf(counts)}</div>
        </li>
      </ul>
      <NewCampaign />
    </>
  );
}

const NewCampaign = () => (
  <p>
    <a href="#/campaigns/new">New campaign</a>
  </p>
);
