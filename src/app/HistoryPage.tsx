import { useCallback, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type {
  ConfirmedCampaign,
  HistoryPage as Page,
  StatusStore,
} from '../modules/campaigns/campaigns.ts';
import { remaining } from '../modules/campaigns/counts.ts';
import { campaignName } from '../modules/campaigns/drafts.ts';
import { hasDamagedCounts } from '../modules/campaigns/progress.ts';
import { campaignAddress } from './campaign-template-address.ts';
import { confirmedText, finishText } from './campaign-dates.ts';
import { EmptyState } from './parts.tsx';
import { ShowMore } from './ShowMore.tsx';
import { STATUS_NAMES } from './ShownCampaign.tsx';
import { useTask } from './use-task.ts';
import { Waiting } from './Waiting.tsx';

interface Props {
  services: { campaigns: Pick<StatusStore, 'listHistory'> };
}

/**
 * Every campaign that was confirmed, because some of its emails may have been sent. So those that are
 * still being sent, paused or cancelled are in it too, each with its status.
 */
export function HistoryPage({ services: { campaigns } }: Props) {
  const { outcome, retry } = useTask(useCallback(() => campaigns.listHistory(), [campaigns]));
  return (
    <>
      {outcome.status === 'done' ? (
        <History firstPage={outcome.value} />
      ) : (
        <Waiting outcome={outcome} retry={retry} />
      )}
      <p>
        <a href="#/campaigns">Back to Campaigns</a>
      </p>
    </>
  );
}

function History({ firstPage }: { firstPage: Page }) {
  const [{ campaigns, unreadable, next }, setShown] = useState(firstPage);
  const list = useRef<HTMLUListElement>(null);
  if (campaigns.length + unreadable === 0) {
    return (
      <EmptyState>
        No campaigns have been sent yet. <a href="#/campaigns/new">New campaign</a>
      </EmptyState>
    );
  }
  const show = (page: Page) => {
    flushSync(() =>
      setShown({
        ...page,
        campaigns: [...campaigns, ...page.campaigns],
        unreadable: unreadable + page.unreadable,
      }),
    );
    // After the last page, the pressed button is gone. So continue at the first new campaign.
    if (document.activeElement !== document.body) return;
    const { children } = list.current!;
    ((children[campaigns.length] ?? list.current) as HTMLElement).focus();
  };
  return (
    <>
      <ul ref={list} className="list" aria-label="Campaign history" tabIndex={-1}>
        {campaigns.map((campaign) => (
          <li key={campaign.id} tabIndex={-1}>
            <a href={campaignAddress(campaign.id)}>
              <div>{campaignName(campaign)}</div>
              <div>{STATUS_NAMES[campaign.status]}</div>
              <div>{numbersText(campaign)}</div>
              <div>Confirmed: {confirmedText(campaign)}</div>
              <div>Finish date: {finishText(campaign)}</div>
            </a>
          </li>
        ))}
      </ul>
      {unreadable > 0 && (
        <p className="error">
          Campaigns that cannot be shown, because their saved entries are damaged:{' '}
          {unreadable.toLocaleString('en-US')}
        </p>
      )}
      {next && <ShowMore loadPage={next} onMore={show} />}
    </>
  );
}

/** Such as "9 sent of 10, 1 failed". "Finished" alone would look like a complete success. */
function numbersText(campaign: ConfirmedCampaign): string {
  if (hasDamagedCounts(campaign)) return 'The saved numbers of this campaign are damaged';
  const { status, counts } = campaign;
  const others: [number, string][] = [
    [counts.failed, 'failed'],
    [counts.uncertain, 'uncertain'],
    [counts.skipped, 'skipped'],
    [remaining(counts), status === 'cancelled' ? 'cancelled' : 'remaining'],
  ];
  return [
    `${counts.sent.toLocaleString('en-US')} sent of ${counts.total.toLocaleString('en-US')}`,
    ...others.flatMap(([count, name]) =>
      count > 0 ? `${count.toLocaleString('en-US')} ${name}` : [],
    ),
  ].join(', ');
}
