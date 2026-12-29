import { useCallback } from 'react';
import type { ConfirmedCampaign } from '../modules/campaigns/campaigns.ts';
import {
  checkPause,
  finishAfterPause,
  type ProgressServices,
  type SendingPause as Pause,
} from '../modules/campaigns/progress.ts';
import type { DailyLimitStore } from '../modules/sending/daily-limit.ts';
import type { Sender } from '../modules/sending/sending-account.ts';
import type { Watcher } from '../shared/watcher.ts';
import { useNow } from './use-now.ts';
import { useWatch } from './use-watch.ts';
import { Waiting } from './Waiting.tsx';

interface Props {
  services: ProgressServices;
  /** It still has emails to send. */
  campaign: ConfirmedCampaign;
}

/**
 * Says why nothing is being sent at the moment. It says nothing while that is not known, because
 * the page itself tells when the connection is lost.
 */
export function SendingPause(props: Props) {
  const { senders } = props.services;
  const { outcome, retry } = useWatch(
    useCallback(
      (watcher: Watcher<string | undefined>) => senders.watchChosenId(watcher),
      [senders],
    ),
  );
  if (outcome.status === 'loading') return null;
  if (outcome.status === 'failed') return <Waiting outcome={outcome} retry={retry} />;
  const { value: chosenId, isLive } = outcome;
  if (!isLive) return null;
  return chosenId === undefined ? (
    <ShownPause {...props} chosenId={undefined} sender={undefined} />
  ) : (
    <OfChosen key={chosenId} {...props} chosenId={chosenId} />
  );
}

function OfChosen({ chosenId, ...props }: Props & { chosenId: string }) {
  const { senders } = props.services;
  const { outcome, retry } = useWatch(
    useCallback(
      (watcher: Watcher<Sender | undefined>) => senders.watchSender(chosenId, watcher),
      [senders, chosenId],
    ),
  );
  if (outcome.status === 'loading') return null;
  if (outcome.status === 'failed') return <Waiting outcome={outcome} retry={retry} />;
  // Without news, the last run would soon look too old.
  if (!outcome.isLive) return null;
  return <ShownPause {...props} chosenId={chosenId} sender={outcome.value} />;
}

interface ShownPauseProps extends Props {
  chosenId: string | undefined;
  sender: Sender | undefined;
}

function ShownPause({ services, campaign, chosenId, sender }: ShownPauseProps) {
  const { now, isWakingUp } = useNow(services.clock);
  const pause = checkPause(campaign, { chosenId, sender }, now);
  if (!pause || isWakingUp) return null;
  if (pause.kind === 'stopped') {
    return (
      <p role="alert" className="error">
        Sending has stopped. {pause.reason} {pause.nextStep}{' '}
        <a href="#/settings">Sending account in Settings</a>
      </p>
    );
  }
  return <LimitPause store={services.dailyLimit} campaign={campaign} pause={pause} />;
}

interface LimitProps {
  store: DailyLimitStore;
  campaign: ConfirmedCampaign;
  pause: Extract<Pause, { kind: 'limit-reached' }>;
}

/**
 * Reads the limit only now, because nothing else needs it. When the owner has changed it since the
 * report, the job may be sending again before it reports the next time.
 */
function LimitPause({ store, campaign, pause }: LimitProps) {
  const { outcome, retry } = useWatch(
    useCallback((watcher: Watcher<number>) => store.watch(watcher), [store]),
  );
  if (outcome.status === 'loading') return <Waiting outcome={outcome} retry={retry} />;
  const { reportedAt, dailyLimit } = pause;
  if (outcome.status === 'done' && dailyLimit !== undefined && dailyLimit !== outcome.value) {
    return null;
  }
  return (
    <div className="warning">
      <p role="status">
        The daily limit is reached, so no emails are being sent right now. Sending continues by
        itself within 24 hours.
      </p>
      <p>
        Reported by the sending account on{' '}
        {reportedAt.toLocaleString('en-US', { dateStyle: 'long', timeStyle: 'short' })}.
      </p>
      {outcome.status === 'done' ? (
        <Finish campaign={campaign} pause={pause} limit={outcome.value} />
      ) : (
        <Waiting outcome={outcome} retry={retry} />
      )}
    </div>
  );
}

function Finish({ campaign, pause, limit }: Omit<LimitProps, 'store'> & { limit: number }) {
  const { waitingFirst } = pause;
  const finish = finishAfterPause(pause, campaign.counts, limit);
  return (
    <p>
      Expected finish: {finish.toLocaleDateString('en-US', { dateStyle: 'full' })}. This is an
      estimate, with at most {limit.toLocaleString('en-US')} {limit === 1 ? 'email' : 'emails'} per
      day.
      {waitingFirst > 0 &&
        ` It includes ${waitingFirst.toLocaleString('en-US')} ${waitingFirst === 1 ? 'email' : 'emails'} of other campaigns that ${waitingFirst === 1 ? 'is' : 'are'} sent first.`}
    </p>
  );
}
