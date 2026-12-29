import { useCallback } from 'react';
import { EMPTY_DRAFT } from '../modules/campaigns/drafts.ts';
import { sortByName } from '../modules/groups/groups.ts';
import { campaignAddress, newTemplateAddress } from './campaign-template-address.ts';
import { CampaignEditor, type EditorServices } from './CampaignEditor.tsx';
import { useTask } from './use-task.ts';
import { Waiting } from './Waiting.tsx';

interface Props {
  services: EditorServices;
  /** The address of the signed-in owner. */
  account: string;
}

const LIST = '#/campaigns';
/** Leaves this page for good, so that the Back button does not return to an old form. */
const backToList = () => window.location.replace(LIST);
/** The Back button then returns to the saved draft, also from the page of a new campaign. */
const openReview = (id: string) => {
  window.history.replaceState(null, '', `${LIST}/${id}`);
  window.location.hash = `${LIST}/${id}/review`;
};
/** The Back button then returns to the saved draft, also when the campaign was just started. */
const openNewTemplate = (id: string) => {
  window.history.replaceState(null, '', campaignAddress(id));
  window.location.hash = newTemplateAddress(id);
};

/** Reads what can be chosen, but no customers. */
async function loadChoices({ customers, templates, groups }: EditorServices) {
  // Counting comes first, because only it reliably reports that the free limit is used up.
  const customerTotal = await customers.count();
  const [allTemplates, allGroups] = await Promise.all([templates.list(), groups.list()]);
  return { customerTotal, templates: sortByName(allTemplates), groups: sortByName(allGroups) };
}

export function NewCampaignPage({ services, account }: Props) {
  const { outcome, retry } = useTask(useCallback(() => loadChoices(services), [services]));
  if (outcome.status !== 'done') return <Waiting outcome={outcome} retry={retry} />;
  return (
    <CampaignEditor
      services={services}
      account={account}
      start={EMPTY_DRAFT}
      choices={outcome.value}
      onSaved={backToList}
      onReview={openReview}
      onNewTemplate={openNewTemplate}
      cancelAddress={LIST}
    />
  );
}

export function EditCampaignPage({ services, account, id }: Props & { id: string }) {
  const load = useCallback(
    async () => ({
      choices: await loadChoices(services),
      draft: await services.campaigns.getDraft(id),
    }),
    [services, id],
  );
  const { outcome, retry } = useTask(load);
  if (outcome.status !== 'done') return <Waiting outcome={outcome} retry={retry} />;
  const { choices, draft } = outcome.value;
  return draft ? (
    <CampaignEditor
      services={services}
      account={account}
      id={id}
      start={draft}
      choices={choices}
      onSaved={backToList}
      onReview={openReview}
      onNewTemplate={openNewTemplate}
      cancelAddress={LIST}
    />
  ) : (
    <MissingDraft />
  );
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
