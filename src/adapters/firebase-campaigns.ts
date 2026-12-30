import {
  Bytes,
  collection,
  deleteField,
  doc,
  documentId,
  getCountFromServer,
  getDocFromServer,
  getDocsFromServer,
  limit,
  orderBy,
  query,
  serverTimestamp,
  startAfter,
  where,
  type DocumentReference,
  type DocumentSnapshot,
  type Firestore,
  type QueryConstraint,
  type Timestamp,
  type Transaction,
} from 'firebase/firestore';
import {
  HISTORY_PER_READ,
  isConfirmed,
  RESULTS_PER_READ,
  type Campaign,
  type ConfirmedCampaign,
  type HistoryPage,
  type RecipientResult,
  type ResultStatus,
} from '../modules/campaigns/campaigns.ts';
import type { AttemptStore, FrozenContent, Recipient } from '../modules/campaigns/confirm.ts';
import {
  readCounts,
  type CampaignCounts,
  type CampaignStore,
} from '../modules/campaigns/counts.ts';
import type { Draft, DraftContent, DraftStore } from '../modules/campaigns/drafts.ts';
import type {
  CurrentCampaigns,
  CurrentCampaignStore,
  LastCampaign,
} from '../modules/campaigns/home.ts';
import { toPicture } from '../modules/sending/campaign-pictures.ts';
import { hasEmail, type FrozenEmail } from '../modules/sending/job-campaign.ts';
import type { TemplatePicture } from '../modules/templates/pictures.ts';
import type { Template } from '../modules/templates/templates.ts';
import type { StopWatching, Watcher } from '../shared/watcher.ts';
import { setPictures, setTemplate } from './firebase-templates.ts';
import { saveTogether } from './firebase-transaction.ts';
import { watchEntry } from './firebase-watch.ts';

const STATUSES: Campaign['status'][] = [
  'draft',
  'preparing',
  'running',
  'paused',
  'cancelled',
  'finished',
];

/**
 * `campaigns/{id}` holds a campaign, with its `status` and, once it is confirmed, its `counts` and
 * a copy of everything that is sent. `campaigns/{id}/recipients/{customerId}` is its frozen list,
 * and `campaigns/{id}/pictures/{1..3}` holds its own pictures. Saving uses transactions, because
 * without a connection they fail, while setDoc() would wait without an end.
 *
 * While a campaign is prepared, `attemptId` says which attempt may write and `progressAt` when it
 * last did. Each step changes `progressAt`, so the database can refuse a step of an old attempt.
 */
export class FirebaseCampaigns
  implements CampaignStore, DraftStore, AttemptStore, CurrentCampaignStore
{
  readonly #database: Firestore;

  constructor(database: Firestore) {
    this.#database = database;
  }

  runningCounts(): Promise<CampaignCounts[]> {
    return this.#countsWith('running');
  }

  pausedCounts(): Promise<CampaignCounts[]> {
    return this.#countsWith('paused');
  }

  async #countsWith(status: Campaign['status']): Promise<CampaignCounts[]> {
    return (await this.#withStatus(status)).map((entry) => readCounts(entry.data()['counts']));
  }

  async listCurrent(atMost: number): Promise<CurrentCampaigns> {
    // Two queries that compare only the status need no index of their own. A range from "paused" to
    // "running" would also read those that are "preparing".
    const running = await this.#confirmedWith('running', atMost);
    // Finding nothing costs a read too.
    const left = atMost - Math.max(running.length, 1);
    const paused = left > 0 ? await this.#confirmedWith('paused', left) : [];
    // One that was paused between the two queries is in both.
    const stillRunning = running.filter(({ id }) => !paused.some((one) => one.id === id));
    return { campaigns: [...stillRunning, ...paused], isMore: paused.length === left };
  }

  async #confirmedWith(status: 'running' | 'paused', atMost: number): Promise<ConfirmedCampaign[]> {
    return (await this.#withStatus(status, limit(atMost))).map(toCampaign).filter(isConfirmed);
  }

  async lastConfirmed(): Promise<LastCampaign | undefined> {
    const campaigns = collection(this.#database, 'campaigns');
    // Only confirmed campaigns have this field, so this finds them with every status.
    const last = query(campaigns, orderBy('confirmedAt', 'desc'), limit(1));
    const [entry] = (await getDocsFromServer(last)).docs;
    if (!entry) return undefined;
    const { name, status, counts } = entry.data();
    return {
      id: entry.id,
      name: toText(name),
      status: toText(status),
      counts: readCounts(counts),
    };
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
      if (!(await transaction.get(entry)).exists()) return;
      // The rules refuse this for a campaign that is no longer a draft.
      transaction.delete(entry);
      // A stopped attempt can have left some.
      setPictures(this.#database, transaction, 'campaigns', id, []);
    });
  }

  async getCampaign(id: string): Promise<Campaign | undefined> {
    return toKnownCampaign(await getDocFromServer(this.#campaign(id)));
  }

  watchCampaign(id: string, watcher: Watcher<Campaign | undefined>): StopWatching {
    return watchEntry(this.#campaign(id), watcher, toKnownCampaign);
  }

  async listResults(id: string, status: ResultStatus, after?: string): Promise<RecipientResult[]> {
    const page = query(
      this.#recipients(id),
      where('status', '==', status),
      orderBy(documentId()),
      ...(after === undefined ? [] : [startAfter(after)]),
      limit(RESULTS_PER_READ),
    );
    return (await getDocsFromServer(page)).docs.map((entry) => {
      const { email, firstName, lastName, reason, isErased } = entry.data();
      return {
        id: entry.id,
        email: toText(email),
        firstName: toText(firstName),
        lastName: toText(lastName),
        ...(isErased === true && { isErased: true as const }),
        reason: typeof reason === 'string' ? reason : undefined,
      };
    });
  }

  async listCampaigns(): Promise<Campaign[]> {
    const campaigns = collection(this.#database, 'campaigns');
    const { docs } = await getDocsFromServer(query(campaigns, where('status', 'in', STATUSES)));
    return docs.map(toCampaign);
  }

  listHistory(): Promise<HistoryPage> {
    return this.#historyPage([]);
  }

  /**
   * Only a campaign that was confirmed has `confirmedAt`, so this needs no search for a status and no
   * index of its own. `start` holds the last entry that was read, and not only its time, because two
   * campaigns can have the same time.
   */
  async #historyPage(start: QueryConstraint[]): Promise<HistoryPage> {
    const history = query(
      collection(this.#database, 'campaigns'),
      orderBy('confirmedAt', 'desc'),
      // Searching adds this same order by itself, but counting after an entry fails without it.
      orderBy(documentId(), 'desc'),
    );
    const read = getDocsFromServer(query(history, ...start, limit(HISTORY_PER_READ)));
    const { docs } = await read.catch(async (error: unknown) => {
      // Only counting reliably reports that the free limit is used up. Then this fails with that.
      await getCountFromServer(query(history, limit(1)));
      throw error;
    });
    const campaigns = docs.flatMap((entry) => {
      const campaign = toKnownCampaign(entry);
      return campaign && isConfirmed(campaign) ? campaign : [];
    });
    const page = { campaigns, unreadable: docs.length - campaigns.length };
    if (docs.length < HISTORY_PER_READ) return page;
    const after = [startAfter(docs.at(-1))];
    // Counting reads no campaign, so nobody has to press a button that finds nothing.
    const rest = await getCountFromServer(query(history, ...after, limit(1)));
    return rest.data().count > 0 ? { ...page, next: () => this.#historyPage(after) } : page;
  }

  getPictures(id: string, count: number): Promise<(TemplatePicture | undefined)[]> {
    return Promise.all(
      Array.from({ length: count }, async (_, index) => {
        const entry = doc(this.#database, 'campaigns', id, 'pictures', `${index + 1}`);
        const saved = (await getDocFromServer(entry)).data();
        const bytes: unknown = saved?.['data'];
        const data = bytes instanceof Bytes ? bytes.toUint8Array() : undefined;
        return toPicture({ data: { ...saved, type: 'image/jpeg', data } });
      }),
    );
  }

  releaseStopped(id: string): Promise<boolean> {
    return saveTogether(this.#database, async (transaction) => {
      const entry = this.#campaign(id);
      const status = statusOf(await transaction.get(entry));
      // The rules refuse this until 5 minutes have passed since `progressAt`.
      if (status === 'preparing') {
        transaction.update(entry, {
          status: 'draft',
          attemptId: deleteField(),
          progressAt: deleteField(),
        });
      }
      // It is a draft already when another device was faster, or when an answer was lost.
      return status === 'preparing' || status === 'draft';
    });
  }

  changeStatus(
    id: string,
    from: readonly Campaign['status'][],
    to: ConfirmedCampaign['status'],
  ): Promise<Campaign['status'] | undefined> {
    return saveTogether(this.#database, async (transaction) => {
      const entry = this.#campaign(id);
      const status = statusOf(await transaction.get(entry)) as Campaign['status'] | undefined;
      if (!status || !from.includes(status)) return status;
      transaction.update(entry, { status: to });
      return to;
    });
  }

  startAttempt(id: string, attemptId: string, isUnchanged: (draft: Draft) => boolean) {
    return saveTogether(this.#database, async (transaction) => {
      const entry = this.#campaign(id);
      const saved = await transaction.get(entry);
      // This was already saved, but the answer was lost.
      if (isCurrent(saved, attemptId)) return 'started';
      if (!isDraft(saved)) return 'not-a-draft';
      if (!isUnchanged(toDraft(saved))) return 'changed';
      transaction.update(entry, {
        status: 'preparing',
        attemptId,
        progressAt: serverTimestamp(),
      });
      return 'started';
    });
  }

  async listRecipientIds(id: string): Promise<string[]> {
    return (await getDocsFromServer(this.#recipients(id))).docs.map((entry) => entry.id);
  }

  changeRecipients(
    id: string,
    attemptId: string,
    { save, remove }: { save: Recipient[]; remove: string[] },
  ): Promise<boolean> {
    return this.#inAttempt(id, attemptId, (transaction, entry) => {
      const recipients = this.#recipients(id);
      for (const customerId of remove) transaction.delete(doc(recipients, customerId));
      for (const { id: customerId, ...fields } of save) {
        transaction.set(doc(recipients, customerId), { ...fields, attemptId });
      }
      transaction.update(entry, progressOf(attemptId));
    });
  }

  savePictures(id: string, attemptId: string, pictures: TemplatePicture[]): Promise<boolean> {
    return this.#inAttempt(id, attemptId, (transaction, entry) => {
      setPictures(this.#database, transaction, 'campaigns', id, pictures);
      transaction.update(entry, progressOf(attemptId));
    });
  }

  finishAttempt(id: string, attemptId: string, content: FrozenContent): Promise<boolean> {
    return this.#inAttempt(id, attemptId, (transaction, entry) => {
      transaction.update(entry, {
        ...content,
        status: 'running',
        attemptId,
        progressAt: deleteField(),
        confirmedAt: serverTimestamp(),
      });
    });
  }

  removeLeftovers(id: string, customerIds: string[]): Promise<void> {
    return saveTogether(this.#database, async (transaction) => {
      if (!isDraft(await transaction.get(this.#campaign(id)))) return;
      const recipients = this.#recipients(id);
      for (const customerId of customerIds) transaction.delete(doc(recipients, customerId));
    });
  }

  /** Does one step, but only while this attempt is the current one. */
  #inAttempt(
    id: string,
    attemptId: string,
    change: (transaction: Transaction, entry: DocumentReference) => void,
  ): Promise<boolean> {
    return saveTogether(this.#database, async (transaction) => {
      const entry = this.#campaign(id);
      if (!isCurrent(await transaction.get(entry), attemptId)) return false;
      change(transaction, entry);
      return true;
    });
  }

  async #withStatus(status: string, ...limits: QueryConstraint[]) {
    const campaigns = collection(this.#database, 'campaigns');
    const found = query(campaigns, where('status', '==', status), ...limits);
    return (await getDocsFromServer(found)).docs;
  }

  #campaign(id: string) {
    return doc(this.#database, 'campaigns', id);
  }

  #recipients(id: string) {
    return collection(this.#database, 'campaigns', id, 'recipients');
  }
}

const statusOf = (entry: DocumentSnapshot): unknown => entry.data()?.['status'];
const toKnownCampaign = (entry: DocumentSnapshot): Campaign | undefined =>
  STATUSES.includes(statusOf(entry) as Campaign['status']) ? toCampaign(entry) : undefined;
const isDraft = (entry: DocumentSnapshot) => statusOf(entry) === 'draft';
const isCurrent = (entry: DocumentSnapshot, attemptId: string) =>
  statusOf(entry) === 'preparing' && entry.data()?.['attemptId'] === attemptId;

/** With the ID, because the rules refuse to change it. That stops an old attempt. */
const progressOf = (attemptId: string) => ({ attemptId, progressAt: serverTimestamp() });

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

const toText = (value: unknown) => (typeof value === 'string' ? value : '');
/** Undefined when it is missing or something else. */
const toKnownDate = (value: unknown): Date | undefined => {
  const time = value as Partial<Timestamp> | null | undefined;
  return typeof time?.toDate === 'function' ? time.toDate() : undefined;
};
/** A missing date is long ago, so that one damaged entry does not hide all campaigns. */
const toDate = (value: unknown) => toKnownDate(value) ?? new Date(0);

const emailOf = ({ template, details, pictureCount }: FrozenEmail): FrozenEmail => ({
  template,
  details,
  pictureCount,
});

function toCampaign(entry: DocumentSnapshot): Campaign {
  const saved = entry.data()!;
  const status = saved['status'] as Campaign['status'];
  const shared = {
    id: entry.id,
    name: toText(saved['name']),
    createdAt: toDate(saved['createdAt']),
  };
  if (status === 'draft') return { ...shared, status };
  const attemptId = toText(saved['attemptId']);
  if (status === 'preparing') return { ...shared, status, attemptId };
  const template = saved['template'] as Partial<Template> | undefined;
  const finishedAt = toKnownDate(saved['finishedAt']);
  return {
    ...shared,
    status,
    attemptId,
    counts: readCounts(saved['counts']),
    subject: toText(template?.subject),
    confirmedBy: toText(saved['confirmedBy']),
    confirmedAt: toDate(saved['confirmedAt']),
    ...(finishedAt && { finishedAt }),
    ...(hasEmail(saved) && { email: emailOf(saved) }),
    ...(saved['problem'] === 'damaged-pictures' && { problem: 'damaged-pictures' as const }),
  };
}
