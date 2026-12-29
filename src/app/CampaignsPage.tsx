import { useCallback, useState } from 'react';
import { loadCampaigns, type Campaign } from '../modules/campaigns/campaigns.ts';
import { deleteDraft, type AttemptStore } from '../modules/campaigns/confirm.ts';
import { campaignName, type DraftStore } from '../modules/campaigns/drafts.ts';
import { ConfirmDialog } from './ConfirmDialog.tsx';
import { EmptyState } from './parts.tsx';
import { STATUS_NAMES, waitingText } from './ShownCampaign.tsx';
import { useTask } from './use-task.ts';
import { Waiting } from './Waiting.tsx';

type Store = DraftStore & AttemptStore;

export function CampaignsPage({ services: { campaigns } }: { services: { campaigns: Store } }) {
  const { outcome, retry } = useTask(useCallback(() => loadCampaigns(campaigns), [campaigns]));
  if (outcome.status !== 'done') return <Waiting outcome={outcome} retry={retry} />;
  return <CampaignList store={campaigns} loaded={outcome.value} />;
}

const newestFirst = (a: Campaign, b: Campaign) => b.createdAt.getTime() - a.createdAt.getTime();

function CampaignList({ store, loaded }: { store: Store; loaded: Campaign[] }) {
  const [campaigns, setCampaigns] = useState(() => loaded.toSorted(newestFirst));
  const [deleting, setDeleting] = useState<Campaign>();
  return (
    <>
      <p>
        <a href="#/campaigns/new">New campaign</a>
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
                {campaign.status === 'running' && <div>{waitingText(campaign)}</div>}
              </a>
              {campaign.status === 'draft' && (
                <div className="buttons">
                  <button
                    type="button"
                    aria-label={`Delete ${campaignName(campaign)}`}
                    onClick={() => setDeleting(campaign)}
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
            await deleteDraft(store, deleting.id);
            setCampaigns(campaigns.filter(({ id }) => id !== deleting.id));
          }}
          onClose={() => setDeleting(undefined)}
        >
          {campaignName(deleting)} will be deleted. This cannot be undone.
        </ConfirmDialog>
      )}
    </>
  );
}
