import { useCallback, useEffect, useRef, useState } from 'react';
import { isConfirmed, loadCampaigns, type Campaign } from '../modules/campaigns/campaigns.ts';
import { deleteDraft, type AttemptStore } from '../modules/campaigns/confirm.ts';
import { campaignName, type DraftStore } from '../modules/campaigns/drafts.ts';
import { endingOf } from '../modules/campaigns/progress.ts';
import { ConfirmDialog } from './ConfirmDialog.tsx';
import { EmptyState } from './parts.tsx';
import { progressText, STATUS_NAMES } from './ShownCampaign.tsx';
import { useTask } from './use-task.ts';
import { Waiting } from './Waiting.tsx';

type Store = DraftStore & AttemptStore;

export function CampaignsPage({ services: { campaigns } }: { services: { campaigns: Store } }) {
  const { outcome, retry } = useTask(useCallback(() => loadCampaigns(campaigns), [campaigns]));
  if (outcome.status !== 'done') return <Waiting outcome={outcome} retry={retry} />;
  return <CampaignList store={campaigns} loaded={outcome.value} />;
}

const isOver = ({ status }: Campaign) => status === 'finished' || status === 'cancelled';
const newestFirst = (a: Campaign, b: Campaign) => b.createdAt.getTime() - a.createdAt.getTime();

function CampaignList({ store, loaded }: { store: Store; loaded: Campaign[] }) {
  const [campaigns, setCampaigns] = useState(() => loaded.toSorted(newestFirst));
  const [deleting, setDeleting] = useState<Campaign>();
  /** It was not deleted, because it is no longer a draft. */
  const [kept, setKept] = useState<Campaign>();
  const message = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    // The button that opened the dialog is gone, so nothing has the focus any more.
    if (!deleting && document.activeElement === document.body) message.current?.focus();
  }, [deleting]);
  return (
    <>
      {kept && (
        <p role="alert" className="error" ref={message} tabIndex={-1}>
          {campaignName(kept)} was not deleted, because it is no longer a draft. Its status is now “
          {STATUS_NAMES[kept.status]}”.
        </p>
      )}
      <p>
        <a href="#/campaigns/new">New campaign</a>
      </p>
      <p>
        <a href="#/campaigns/history">Campaign history</a>
      </p>
      {campaigns.length === 0 ? (
        <EmptyState>
          There are no campaigns yet. Create the first one with the link above.
        </EmptyState>
      ) : (
        <ul className="list" aria-label="Campaigns">
          {campaigns.map((campaign) => (
            <li key={campaign.id}>
              <a href={`#/campaigns/${campaign.id}`}>
                <div>{campaignName(campaign)}</div>
                <div>{STATUS_NAMES[campaign.status]}</div>
                {isConfirmed(campaign) && (
                  <div>
                    {progressText(campaign)}
                    {/* "Finished" alone would look like a complete success. */}
                    {isOver(campaign) &&
                      endingOf(campaign.counts) !== 'all-sent' &&
                      ` of ${campaign.counts.total.toLocaleString('en-US')}`}
                    {isOver(campaign) &&
                      campaign.counts.uncertain > 0 &&
                      `, ${campaign.counts.uncertain.toLocaleString('en-US')} uncertain`}
                  </div>
                )}
              </a>
              {campaign.status === 'draft' && (
                <div className="buttons">
                  <button
                    type="button"
                    aria-label={`Delete ${campaignName(campaign)}`}
                    onClick={() => {
                      setKept(undefined);
                      setDeleting(campaign);
                    }}
                  >
                    Delete
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {deleting && (
        <ConfirmDialog
          title="Delete campaign?"
          confirmLabel="Delete"
          action={async () => {
            const current = await deleteDraft(store, deleting.id);
            setKept(current);
            setCampaigns(
              campaigns.flatMap((one) => (one.id === deleting.id ? (current ?? []) : one)),
            );
          }}
          onClose={() => setDeleting(undefined)}
        >
          {campaignName(deleting)} will be deleted. This cannot be undone.
        </ConfirmDialog>
      )}
    </>
  );
}
