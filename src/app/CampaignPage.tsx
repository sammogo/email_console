import { useCallback } from 'react';
import { loadCampaign, type StatusStore } from '../modules/campaigns/campaigns.ts';
import { EMPTY_DRAFT } from '../modules/campaigns/drafts.ts';
import { sortByName } from '../modules/groups/groups.ts';
import { campaignAddress, newTemplateAddress } from './campaign-template-address.ts';
import { CampaignEditor, type EditorServices } from './CampaignEditor.tsx';
import { PageHeading } from './parts.tsx';
import { ShownCampaign } from './ShownCampaign.tsx';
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
async function loadChoices({ templates, groups }: EditorServices, customerTotal: number) {
  const [allTemplates, allGroups] = await Promise.all([templates.list(), groups.list()]);
  return { customerTotal, templates: sortByName(allTemplates), groups: sortByName(allGroups) };
}

export function NewCampaignPage({ services, account }: Props) {
  const load = useCallback(
    // Counting comes first, because only it reliably reports that the free limit is used up.
    async () => loadChoices(services, await services.customers.count()),
    [services],
  );
  const { outcome, retry } = useTask(load);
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

interface EditProps extends Props {
  services: EditorServices & { campaigns: StatusStore };
  id: string;
}

/** Reads a campaign, and what can be chosen in it while it is a draft. */
async function openCampaign(services: EditProps['services'], id: string) {
  const { campaigns, customers } = services;
  // Counting comes first, because only it reliably reports that the free limit is used up.
  const customerTotal = await customers.count();
  const campaign = await loadCampaign(campaigns, id);
  if (campaign?.status !== 'draft') return { campaign };
  const [draft, choices] = await Promise.all([
    campaigns.getDraft(id),
    loadChoices(services, customerTotal),
  ]);
  return { draft, choices };
}

/** Changes a draft, or shows a campaign that is no longer one. It has its own heading. */
export function EditCampaignPage({ services, account, id }: EditProps) {
  const { outcome, retry } = useTask(useCallback(() => openCampaign(services, id), [services, id]));
  const opened = outcome.status === 'done' ? outcome.value : undefined;
  return (
    <>
      <PageHeading name={opened?.campaign ? 'Campaign' : 'Edit campaign'} />
      {outcome.status !== 'done' ? (
        <Waiting outcome={outcome} retry={retry} />
      ) : outcome.value.draft ? (
        <CampaignEditor
          services={services}
          account={account}
          id={id}
          start={outcome.value.draft}
          choices={outcome.value.choices}
          onSaved={backToList}
          onReview={openReview}
          onNewTemplate={openNewTemplate}
          cancelAddress={LIST}
        />
      ) : (
        <ShownCampaign campaign={outcome.value.campaign} onCheck={retry} />
      )}
    </>
  );
}
