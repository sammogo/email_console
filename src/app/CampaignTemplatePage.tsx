import { useCallback, useState } from 'react';
import { flushSync } from 'react-dom';
import { openDraft } from '../modules/campaigns/campaigns.ts';
import { createTemplateForDraft, type DraftStore } from '../modules/campaigns/drafts.ts';
import type { ProgressServices } from '../modules/campaigns/progress.ts';
import type { changeTemplate } from '../modules/templates/templates.ts';
import {
  campaignAddress,
  emptyTemplateAddress,
  newTemplateAddress,
  type CampaignTemplate,
} from './campaign-template-address.ts';
import { ExamplesPage } from './ExamplesPage.tsx';
import { ShownCampaign } from './ShownCampaign.tsx';
import { TemplateEditor, type EditorServices } from './TemplateEditor.tsx';
import { useTask } from './use-task.ts';
import { Waiting } from './Waiting.tsx';

interface Props extends CampaignTemplate {
  services: EditorServices & ProgressServices & { campaigns: DraftStore };
  /** The address of the signed-in owner. */
  account: string;
}

/** Makes a new template for a saved campaign draft, and then returns to that draft. */
export function CampaignTemplatePage({ services, account, campaignId, start }: Props) {
  const { campaigns } = services;
  const { outcome, retry } = useTask(
    useCallback(
      () => openDraft(campaigns, campaignId, () => campaigns.getDraft(campaignId)),
      [campaigns, campaignId],
    ),
  );
  /** The template was saved, but the draft was no longer there. */
  const [isOnlyTemplate, setIsOnlyTemplate] = useState(false);

  const create: typeof changeTemplate = async (_services, ...template) => {
    const result = await createTemplateForDraft(services, campaignId, ...template);
    if (result.status === 'saved' && !result.isChosen) {
      // This closes the editor at once, so that it does not return to the campaign.
      flushSync(() => setIsOnlyTemplate(true));
    }
    return result;
  };

  if (isOnlyTemplate) {
    return (
      <>
        <p role="alert" className="error">
          Your template was saved, but the campaign was deleted or confirmed on another device. So
          the template was not chosen in it. You can find the template in Templates.
        </p>
        <p>
          <a href="#/templates">Go to Templates</a>
        </p>
        <p>
          <a href="#/campaigns">Back to Campaigns</a>
        </p>
      </>
    );
  }
  if (outcome.status !== 'done') return <Waiting outcome={outcome} retry={retry} />;
  if (!outcome.value.opened) {
    const { campaign } = outcome.value;
    return <ShownCampaign services={services} campaign={campaign} onCheck={retry} />;
  }
  const campaign = campaignAddress(campaignId);
  return start ? (
    <TemplateEditor
      key={start.name}
      services={services}
      account={account}
      start={start}
      create={create}
      // Leaves the editor for good, so that the Back button does not return to an old form.
      onSaved={() => window.location.replace(campaign)}
      cancelAddress={campaign}
    />
  ) : (
    <ExamplesPage
      address={newTemplateAddress(campaignId)}
      emptyAddress={emptyTemplateAddress(campaignId)}
      back={{ address: campaign, label: 'Back to the campaign' }}
    />
  );
}
