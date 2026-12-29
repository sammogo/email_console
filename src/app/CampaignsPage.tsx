import { useCallback, useState } from 'react';
import { campaignName, type Draft, type DraftStore } from '../modules/campaigns/drafts.ts';
import { ConfirmDialog } from './ConfirmDialog.tsx';
import { EmptyState } from './parts.tsx';
import { useTask } from './use-task.ts';
import { Waiting } from './Waiting.tsx';

export function CampaignsPage({
  services: { campaigns },
}: {
  services: { campaigns: DraftStore };
}) {
  const { outcome, retry } = useTask(useCallback(() => campaigns.listDrafts(), [campaigns]));
  if (outcome.status !== 'done') return <Waiting outcome={outcome} retry={retry} />;
  return <CampaignList store={campaigns} loaded={outcome.value} />;
}

const newestFirst = (a: Draft, b: Draft) => b.createdAt.getTime() - a.createdAt.getTime();

function CampaignList({ store, loaded }: { store: DraftStore; loaded: Draft[] }) {
  const [drafts, setDrafts] = useState(() => loaded.toSorted(newestFirst));
  const [deleting, setDeleting] = useState<Draft>();
  return (
    <>
      <p>
        <a href="#/campaigns/new">New campaign</a>
      </p>
      {drafts.length === 0 ? (
        <EmptyState>
          There are no campaigns yet. Create the first one with the link above.
        </EmptyState>
      ) : (
        <ul className="list" aria-label="Campaigns">
          {drafts.map((draft) => (
            <li key={draft.id}>
              <a href={`#/campaigns/${draft.id}`}>
                <div>{campaignName(draft)}</div>
                <div>Draft</div>
              </a>
              <div className="buttons">
                <button
                  type="button"
                  aria-label={`Delete ${campaignName(draft)}`}
                  onClick={() => setDeleting(draft)}
                >
                  Delete
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {deleting && (
        <ConfirmDialog
          title="Delete campaign?"
          confirmLabel="Delete"
          action={async () => {
            await store.removeDraft(deleting.id);
            setDrafts(drafts.filter(({ id }) => id !== deleting.id));
          }}
          onClose={() => setDeleting(undefined)}
        >
          {campaignName(deleting)} will be deleted. This cannot be undone.
        </ConfirmDialog>
      )}
    </>
  );
}
