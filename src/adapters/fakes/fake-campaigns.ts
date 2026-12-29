import type { CampaignCounts, CampaignStore } from '../../modules/campaigns/counts.ts';
import type { Draft, DraftContent, DraftStore } from '../../modules/campaigns/drafts.ts';
import { fakeError } from './fake-error.ts';

/** Keeps drafts and the counts of running campaigns in memory, and can imitate a lost connection. */
export class FakeCampaigns implements CampaignStore, DraftStore {
  offline = false;
  /** Counts the documents that were read. */
  reads = 0;
  running: CampaignCounts[] = [];
  readonly #drafts = new Map<string, Draft>();

  async runningCounts(): Promise<CampaignCounts[]> {
    await this.#connect();
    this.reads += this.running.length;
    return [...this.running];
  }

  async addDraft(draft: Draft): Promise<void> {
    await this.#connect();
    const { createdBy, createdAt } = this.#drafts.get(draft.id) ?? draft;
    this.#drafts.set(draft.id, { ...draft, createdBy, createdAt });
  }

  async getDraft(id: string): Promise<Draft | undefined> {
    await this.#connect();
    this.reads += 1;
    return this.#drafts.get(id);
  }

  async listDrafts(): Promise<Draft[]> {
    await this.#connect();
    this.reads += this.#drafts.size;
    return [...this.#drafts.values()];
  }

  async replaceDraft(id: string, content: DraftContent): Promise<boolean> {
    await this.#connect();
    const draft = this.#drafts.get(id);
    if (!draft) return false;
    this.#drafts.set(id, { ...draft, ...content });
    return true;
  }

  async removeDraft(id: string): Promise<void> {
    await this.#connect();
    this.#drafts.delete(id);
  }

  #connect(): Promise<void> {
    return this.offline
      ? Promise.reject(fakeError('unavailable', 'No connection.'))
      : Promise.resolve();
  }
}
