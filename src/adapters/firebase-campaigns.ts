import {
  collection,
  doc,
  getDocFromServer,
  getDocsFromServer,
  query,
  where,
  type DocumentSnapshot,
  type Firestore,
  type Timestamp,
} from 'firebase/firestore';
import {
  readCounts,
  type CampaignCounts,
  type CampaignStore,
} from '../modules/campaigns/counts.ts';
import type { Draft, DraftContent, DraftStore } from '../modules/campaigns/drafts.ts';
import type { TemplatePicture } from '../modules/templates/pictures.ts';
import type { Template } from '../modules/templates/templates.ts';
import { setTemplate } from './firebase-templates.ts';
import { saveTogether } from './firebase-transaction.ts';

/**
 * `campaigns/{id}` holds a campaign, with its `status` and, once it is confirmed, its `counts`.
 * Saving uses transactions, because without a connection they fail, while setDoc() would wait
 * without an end.
 */
export class FirebaseCampaigns implements CampaignStore, DraftStore {
  readonly #database: Firestore;

  constructor(database: Firestore) {
    this.#database = database;
  }

  async runningCounts(): Promise<CampaignCounts[]> {
    return (await this.#withStatus('running')).map((entry) => readCounts(entry.data()['counts']));
  }

  addDraft({ id, ...fields }: Draft): Promise<void> {
    return saveTogether(this.#database, async (transaction) => {
      const entry = this.#campaign(id);
      // It exists when the answer to an earlier try was lost. Its creation time then stays.
      if ((await transaction.get(entry)).exists()) transaction.update(entry, contentOf(fields));
      else transaction.set(entry, { ...fields, status: 'draft' });
    });
  }

  async getDraft(id: string): Promise<Draft | undefined> {
    const entry = await getDocFromServer(this.#campaign(id));
    return isDraft(entry) ? toDraft(entry) : undefined;
  }

  async listDrafts(): Promise<Draft[]> {
    return (await this.#withStatus('draft')).map(toDraft);
  }

  replaceDraft(id: string, content: DraftContent): Promise<boolean> {
    return saveTogether(this.#database, async (transaction) => {
      const entry = this.#campaign(id);
      if (!isDraft(await transaction.get(entry))) return false;
      transaction.update(entry, contentOf(content));
      return true;
    });
  }

  addTemplate(id: string, template: Template, pictures: TemplatePicture[]): Promise<boolean> {
    return saveTogether(this.#database, async (transaction) => {
      const entry = this.#campaign(id);
      const isThere = isDraft(await transaction.get(entry));
      setTemplate(this.#database, transaction, template, pictures);
      // Only this field, so that recipients who were changed on another device stay.
      if (isThere) transaction.update(entry, { templateId: template.id });
      return isThere;
    });
  }

  removeDraft(id: string): Promise<void> {
    return saveTogether(this.#database, async (transaction) => {
      const entry = this.#campaign(id);
      // The rules refuse this for a campaign that is no longer a draft.
      if ((await transaction.get(entry)).exists()) transaction.delete(entry);
    });
  }

  async #withStatus(status: string) {
    const campaigns = collection(this.#database, 'campaigns');
    return (await getDocsFromServer(query(campaigns, where('status', '==', status)))).docs;
  }

  #campaign(id: string) {
    return doc(this.#database, 'campaigns', id);
  }
}

const isDraft = (entry: DocumentSnapshot) => entry.data()?.['status'] === 'draft';

/** Only the fields that the owner can change. */
const contentOf = ({ name, templateId, audience }: DraftContent) => ({
  name,
  templateId,
  audience,
});

function toDraft(entry: DocumentSnapshot): Draft {
  const { createdBy, createdAt, ...fields } = entry.data() as Omit<Draft, 'id' | 'createdAt'> & {
    createdAt: Timestamp;
  };
  return { ...contentOf(fields), id: entry.id, createdBy, createdAt: createdAt.toDate() };
}
