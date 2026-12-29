import type { Clock } from '../../shared/clock.ts';
import type { StopWatching, Watcher } from '../../shared/watcher.ts';
import {
  HISTORY_PER_READ,
  isConfirmed,
  RESULTS_PER_READ,
  type Campaign,
  type CampaignProblem,
  type ConfirmedCampaign,
  type HistoryPage,
  type RecipientResult,
  type ResultStatus,
} from '../../modules/campaigns/campaigns.ts';
import type { AttemptStore, FrozenContent, Recipient } from '../../modules/campaigns/confirm.ts';
import type { CampaignCounts, CampaignStore } from '../../modules/campaigns/counts.ts';
import type { Draft, DraftContent, DraftStore } from '../../modules/campaigns/drafts.ts';
import type {
  CurrentCampaigns,
  CurrentCampaignStore,
  LastCampaign,
} from '../../modules/campaigns/home.ts';
import { hasEmail } from '../../modules/sending/job-campaign.ts';
import type { TemplatePicture } from '../../modules/templates/pictures.ts';
import type { Template, TemplateStore } from '../../modules/templates/templates.ts';
import { FakeClock } from './fake-clock.ts';
import { fakeError } from './fake-error.ts';
import { FakeTemplates } from './fake-templates.ts';
import { FakeWatching } from './fake-watching.ts';

type SavedRecipient = Recipient & { attemptId: string };

/** A campaign as the database holds it. */
interface Saved {
  draft: Draft;
  status: Campaign['status'];
  attemptId: string;
  progressAt: Date;
  frozen?: FrozenContent & { confirmedAt: Date; finishedAt?: Date };
  recipients: Map<string, SavedRecipient>;
  pictures: TemplatePicture[];
  problem?: CampaignProblem;
}

const STOPPED_AFTER = 5 * 60_000;

/**
 * Keeps campaigns in memory, and refuses what the database rules refuse. It can imitate a lost
 * connection, also after any number of steps.
 */
export class FakeCampaigns
  implements CampaignStore, DraftStore, AttemptStore, CurrentCampaignStore
{
  offline = false;
  /** Counts the documents that were read, without the lists of recipients. */
  reads = 0;
  readonly watching = new FakeWatching();
  /** What listResults() finds in every campaign. */
  results: Partial<Record<ResultStatus, RecipientResult[]>> = {};
  /** How many recipients each call of listResults() read. */
  readonly resultReads: number[] = [];
  /** How many damaged entries each page of the history has. */
  unreadable = 0;
  /** The counts of running campaigns that are not in this list otherwise. */
  running: CampaignCounts[] = [];
  /** The same for paused campaigns. */
  paused: CampaignCounts[] = [];
  /** The connection is lost after this many more steps. Each call is one step. */
  stepsLeft = Infinity;
  /** The first step after that is still saved, and only its answer is lost. */
  losesAnswer = false;
  /** The error of a lost connection, or of another problem. */
  problem = fakeError('unavailable', 'No connection.');
  readonly #campaigns = new Map<string, Saved>();
  readonly #templates: TemplateStore;
  readonly #clock: Clock;

  /** `templates` receives the templates that are added for a draft. */
  constructor(templates: TemplateStore = new FakeTemplates(), clock: Clock = new FakeClock()) {
    this.#templates = templates;
    this.#clock = clock;
  }

  /** What is saved for a confirmed campaign. */
  frozen(id: string): Saved['frozen'] {
    return this.#campaigns.get(id)?.frozen;
  }

  /** Everybody in the list of a campaign, sorted by ID. */
  recipients(id: string): SavedRecipient[] {
    const saved = [...(this.#campaigns.get(id)?.recipients.values() ?? [])];
    return saved.sort((a, b) => a.id.localeCompare(b.id));
  }

  /** The campaign's own pictures, also those that a stopped attempt left there. */
  pictures(id: string): TemplatePicture[] {
    return this.#campaigns.get(id)?.pictures ?? [];
  }

  /** Does what the cloud job does when it cannot send a confirmed campaign. */
  stopSending(id: string, problem: CampaignProblem): void {
    this.#campaigns.get(id)!.problem = problem;
  }

  /** Does what the cloud job does with every other result of a confirmed campaign. */
  saveCounts(id: string, counts: CampaignCounts): void {
    this.#campaigns.get(id)!.frozen!.counts = counts;
  }

  /** Does what the cloud job does with the last result of a confirmed campaign. */
  endSending(id: string, counts: CampaignCounts): void {
    const saved = this.#campaigns.get(id)!;
    saved.status = 'finished';
    Object.assign(saved.frozen!, { counts, finishedAt: this.#clock.now() });
  }

  runningCounts(): Promise<CampaignCounts[]> {
    return this.#countsWith('running', this.running);
  }

  pausedCounts(): Promise<CampaignCounts[]> {
    return this.#countsWith('paused', this.paused);
  }

  #countsWith(wanted: Campaign['status'], others: CampaignCounts[]): Promise<CampaignCounts[]> {
    return this.#step(() => {
      const own = [...this.#campaigns.values()].flatMap(({ status, frozen }) =>
        frozen && status === wanted ? frozen.counts : [],
      );
      const all = [...others, ...own];
      this.reads += all.length;
      return all;
    });
  }

  listCurrent(atMost: number): Promise<CurrentCampaigns> {
    return this.#step(() => {
      const find = (wanted: Campaign['status'], count: number) =>
        this.#confirmed()
          .filter(({ status }) => status === wanted)
          .slice(0, count);
      const running = find('running', atMost);
      // As in the real database, finding nothing takes a place too.
      const left = atMost - Math.max(running.length, 1);
      const paused = find('paused', left);
      const campaigns = [...running, ...paused];
      this.reads += campaigns.length;
      return { campaigns, isMore: paused.length === left };
    });
  }

  lastConfirmed(): Promise<LastCampaign | undefined> {
    return this.#step(() => {
      const [last] = this.#confirmed().sort(
        (a, b) => b.confirmedAt.getTime() - a.confirmedAt.getTime(),
      );
      if (!last) return undefined;
      this.reads += 1;
      const { id, name, status, counts } = last;
      return { id, name, status, counts };
    });
  }

  changeStatus(
    id: string,
    from: readonly Campaign['status'][],
    to: ConfirmedCampaign['status'],
  ): Promise<Campaign['status'] | undefined> {
    return this.#step(() => {
      const saved = this.#campaigns.get(id);
      if (!saved || !from.includes(saved.status)) return saved?.status;
      saved.status = to;
      this.watching.tell();
      return to;
    });
  }

  addDraft(draft: Draft): Promise<void> {
    return this.#step(() => {
      const saved = this.#campaigns.get(draft.id);
      if (saved && saved.status !== 'draft') throw fakeError('permission-denied');
      const { createdBy, createdAt } = saved?.draft ?? draft;
      this.#campaigns.set(draft.id, {
        attemptId: '',
        progressAt: new Date(0),
        recipients: new Map(),
        pictures: [],
        ...saved,
        status: 'draft',
        draft: { ...draft, createdBy, createdAt },
      });
    });
  }

  getDraft(id: string): Promise<Draft | undefined> {
    return this.#step(() => {
      this.reads += 1;
      return this.#draft(id)?.draft;
    });
  }

  listDrafts(): Promise<Draft[]> {
    return this.#step(() => {
      const drafts = [...this.#campaigns.values()].filter(({ status }) => status === 'draft');
      this.reads += drafts.length;
      return drafts.map(({ draft }) => draft);
    });
  }

  replaceDraft(id: string, content: DraftContent): Promise<boolean> {
    return this.#step(() => {
      const saved = this.#draft(id);
      if (!saved) return false;
      saved.draft = { ...saved.draft, ...content };
      return true;
    });
  }

  addTemplate(id: string, template: Template, pictures: TemplatePicture[]): Promise<boolean> {
    return this.#step(async () => {
      await this.#templates.add(template, pictures);
      const saved = this.#draft(id);
      if (!saved) return false;
      saved.draft = { ...saved.draft, templateId: template.id };
      return true;
    });
  }

  removeDraft(id: string): Promise<void> {
    return this.#step(() => {
      if (this.#campaigns.has(id) && !this.#draft(id)) throw fakeError('permission-denied');
      this.#campaigns.delete(id);
    });
  }

  getCampaign(id: string): Promise<Campaign | undefined> {
    return this.#step(() => {
      this.reads += 1;
      const saved = this.#campaigns.get(id);
      return saved && toCampaign(saved);
    });
  }

  watchCampaign(id: string, watcher: Watcher<Campaign | undefined>): StopWatching {
    const read = () => {
      const saved = this.#campaigns.get(id);
      return saved && toCampaign(saved);
    };
    const onRead = () => (this.reads += 1);
    return this.watching.watch({ read, onRead, isOffline: () => this.offline }, watcher);
  }

  listResults(_id: string, status: ResultStatus, after = ''): Promise<RecipientResult[]> {
    return this.#step(() => {
      const page = (this.results[status] ?? [])
        .filter((one) => one.id > after)
        .sort((a, b) => a.id.localeCompare(b.id))
        .slice(0, RESULTS_PER_READ);
      this.resultReads.push(page.length);
      return page;
    });
  }

  listCampaigns(): Promise<Campaign[]> {
    return this.#step(() => {
      this.reads += this.#campaigns.size;
      return [...this.#campaigns.values()].map(toCampaign);
    });
  }

  listHistory(): Promise<HistoryPage> {
    return this.#historyPage(0);
  }

  #historyPage(start: number): Promise<HistoryPage> {
    return this.#step(() => {
      const history = [...this.#campaigns.values()]
        .map(toCampaign)
        .filter(isConfirmed)
        .sort((a, b) => b.confirmedAt.getTime() - a.confirmedAt.getTime());
      const end = start + HISTORY_PER_READ;
      const campaigns = history.slice(start, end);
      this.reads += campaigns.length;
      const page = { campaigns, unreadable: this.unreadable };
      return end < history.length ? { ...page, next: () => this.#historyPage(end) } : page;
    });
  }

  getPictures(id: string, count: number): Promise<(TemplatePicture | undefined)[]> {
    return this.#step(() => {
      this.reads += count;
      return Array.from({ length: count }, (_, index) => this.pictures(id)[index]);
    });
  }

  releaseStopped(id: string): Promise<boolean> {
    return this.#step(() => {
      const saved = this.#campaigns.get(id);
      if (saved?.status === 'preparing') {
        const quietFor = this.#clock.now().getTime() - saved.progressAt.getTime();
        if (quietFor < STOPPED_AFTER) throw fakeError('permission-denied');
        saved.status = 'draft';
      }
      return saved?.status === 'draft';
    });
  }

  startAttempt(id: string, attemptId: string, isUnchanged: (draft: Draft) => boolean) {
    return this.#step(() => {
      const saved = this.#draft(id);
      if (!saved) return 'not-a-draft';
      if (!isUnchanged(saved.draft)) return 'changed';
      Object.assign(saved, { status: 'preparing', attemptId, progressAt: this.#clock.now() });
      return 'started';
    });
  }

  listRecipientIds(id: string): Promise<string[]> {
    return this.#step(() => this.recipients(id).map((recipient) => recipient.id));
  }

  changeRecipients(
    id: string,
    attemptId: string,
    { save, remove }: { save: Recipient[]; remove: string[] },
  ): Promise<boolean> {
    return this.#step(() => {
      if (save.length + remove.length + 1 > 500) throw fakeError('invalid-argument');
      const saved = this.#attempt(id, attemptId);
      if (!saved) return false;
      for (const one of remove) saved.recipients.delete(one);
      for (const one of save) saved.recipients.set(one.id, { ...one, attemptId });
      saved.progressAt = this.#clock.now();
      return true;
    });
  }

  savePictures(id: string, attemptId: string, pictures: TemplatePicture[]): Promise<boolean> {
    return this.#step(() => {
      const saved = this.#attempt(id, attemptId);
      if (!saved) return false;
      saved.pictures = structuredClone(pictures);
      saved.progressAt = this.#clock.now();
      return true;
    });
  }

  finishAttempt(id: string, attemptId: string, content: FrozenContent): Promise<boolean> {
    return this.#step(() => {
      const saved = this.#attempt(id, attemptId);
      if (!saved) return false;
      saved.status = 'running';
      // A copy, as in a real database, so that nothing outside can change it.
      saved.frozen = { ...structuredClone(content), confirmedAt: this.#clock.now() };
      return true;
    });
  }

  removeLeftovers(id: string, customerIds: string[]): Promise<void> {
    return this.#step(() => {
      const saved = this.#draft(id);
      for (const one of customerIds) saved?.recipients.delete(one);
    });
  }

  #confirmed(): ConfirmedCampaign[] {
    return [...this.#campaigns.values()].map(toCampaign).filter(isConfirmed);
  }

  #draft(id: string): Saved | undefined {
    const saved = this.#campaigns.get(id);
    return saved?.status === 'draft' ? saved : undefined;
  }

  #attempt(id: string, attemptId: string): Saved | undefined {
    const saved = this.#campaigns.get(id);
    return saved?.status === 'preparing' && saved.attemptId === attemptId ? saved : undefined;
  }

  async #step<T>(work: () => T | Promise<T>): Promise<T> {
    // As with a real database, other work can happen before the step.
    await Promise.resolve();
    if (this.offline || this.stepsLeft < 0) throw this.problem;
    this.stepsLeft -= 1;
    const isLost = this.stepsLeft < 0;
    if (isLost && !this.losesAnswer) throw this.problem;
    const result = await work();
    if (isLost) throw this.problem;
    return result;
  }
}

function toCampaign({ draft, status, attemptId, frozen, problem }: Saved): Campaign {
  const shared = { id: draft.id, name: draft.name, createdAt: draft.createdAt };
  if (frozen && status !== 'draft' && status !== 'preparing') {
    const { template, details, pictureCount, finishedAt, ...others } = frozen;
    return {
      ...{ ...shared, status, attemptId, ...others, subject: template.subject },
      ...(finishedAt && { finishedAt }),
      ...(hasEmail(frozen) && { email: { template, details, pictureCount } }),
      ...(problem && { problem }),
    };
  }
  return status === 'preparing' ? { ...shared, status, attemptId } : { ...shared, status: 'draft' };
}
