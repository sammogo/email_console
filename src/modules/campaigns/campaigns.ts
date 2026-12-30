/** Campaigns with their status, also after they are confirmed. */
import type { StopWatching, Watcher } from '../../shared/watcher.ts';
import type { FrozenEmail } from '../sending/job-campaign.ts';
import type { OutcomeReasons } from '../sending/outcome-reason.ts';
import type { TemplatePicture } from '../templates/pictures.ts';
import type { CampaignCounts } from './counts.ts';

interface AnyCampaign {
  id: string;
  /** Can be empty. */
  name: string;
  createdAt: Date;
}

/** Why the cloud job sends nothing of a campaign. It saves this code, and removes it afterwards. */
export type CampaignProblem = 'damaged-pictures';

/** A campaign that was confirmed. Nobody can change its email or recipients any more. */
export interface ConfirmedCampaign extends AnyCampaign {
  /**
   * The cloud job finishes it, together with the result of the last email. The owner pauses, resumes
   * and cancels it. A cancelled campaign stays cancelled.
   */
  status: 'running' | 'paused' | 'cancelled' | 'finished';
  /** The attempt that saved it. */
  attemptId: string;
  counts: CampaignCounts;
  /** As it was confirmed, so names are not filled in. */
  subject: string;
  confirmedBy: string;
  confirmedAt: Date;
  /**
   * When the last email got its result. Only a finished campaign has it, and one that finished before
   * EC-033 does not.
   */
  finishedAt?: Date;
  /** Everything that was confirmed, except the pictures. Missing when the entry is damaged. */
  email?: FrozenEmail;
  /** Missing when there is none. */
  problem?: CampaignProblem;
}

export type Campaign =
  | (AnyCampaign & { status: 'draft' })
  /** Its recipients are being saved. The cloud job does not look at it yet. */
  | (AnyCampaign & { status: 'preparing'; attemptId: string })
  | ConfirmedCampaign;

/** Whether it was confirmed, so that the cloud job may have sent some of it. */
export const isConfirmed = (campaign: Campaign): campaign is ConfirmedCampaign =>
  campaign.status !== 'draft' && campaign.status !== 'preparing';

/** She can look at it, but not change it. */
export type LockedCampaign = Exclude<Campaign, { status: 'draft' }>;

/** Everybody with one of these results has a reason, unless it was saved before EC-028. */
export type ResultStatus = keyof OutcomeReasons;

/** A recipient who did not get her email, or perhaps did not. As she was when it was confirmed. */
export interface RecipientResult {
  /** The ID of the customer. */
  id: string;
  /** Empty when the entry is damaged or erased, as the names. */
  email: string;
  firstName: string;
  lastName: string;
  /** She was deleted, so the cloud job erased her name and address. */
  isErased?: true;
  /** The saved code, which can be unknown. */
  reason: string | undefined;
}

/** How many recipients are read at once. */
export const RESULTS_PER_READ = 50;

/** How many campaigns of the history are read at once. */
export const HISTORY_PER_READ = 20;

/** A part of the history. The campaign that was confirmed last comes first. */
export interface HistoryPage {
  campaigns: ConfirmedCampaign[];
  /** How many more entries were read here, but are too damaged to show. */
  unreadable: number;
  /** Reads the campaigns before these. Missing when there are none. */
  next?: () => Promise<HistoryPage>;
}

export interface StatusStore {
  getCampaign(id: string): Promise<Campaign | undefined>;
  /** Gives the same as getCampaign(), and each change. */
  watchCampaign(id: string, watcher: Watcher<Campaign | undefined>): StopWatching;
  /**
   * Reads the next 50 recipients with this result, after the one with the ID `after`. They are
   * sorted by ID, because Firestore would need an index of its own for any other order.
   */
  listResults(id: string, status: ResultStatus, after?: string): Promise<RecipientResult[]>;
  /** Reads all campaigns, in any order. */
  listCampaigns(): Promise<Campaign[]>;
  /** Reads the 20 campaigns that were confirmed last. Drafts are never in it. */
  listHistory(): Promise<HistoryPage>;
  /**
   * Reads the campaign's own copies of its first `count` pictures, in their order. One that is
   * missing or damaged is undefined.
   */
  getPictures(id: string, count: number): Promise<(TemplatePicture | undefined)[]>;
  /**
   * Makes a draft again of a campaign that was being prepared without progress for 5 minutes. The
   * database decides this with its own clock, and refuses it earlier. Returns false, and changes
   * nothing, when the campaign is not being prepared any more.
   */
  releaseStopped(id: string): Promise<boolean>;
  /**
   * Changes the status to `to`, but only while it is one of `from`. Returns the status afterwards, or
   * nothing when there is no such campaign. Changes nothing when the status is `to` already.
   */
  changeStatus(
    id: string,
    from: readonly Campaign['status'][],
    to: ConfirmedCampaign['status'],
  ): Promise<Campaign['status'] | undefined>;
}

/** How a campaign is now. Returns nothing when it was deleted since it was read. */
async function releaseIfStopped(
  store: StatusStore,
  campaign: Campaign,
): Promise<Campaign | undefined> {
  if (campaign.status !== 'preparing') return campaign;
  const { id, name, createdAt } = campaign;
  // A failure is normal before 5 minutes have passed. The free limit for saving can also be used up
  // while reading still works, and then the owner must be able to see her campaigns.
  const isDraft = await store.releaseStopped(id).catch(() => false);
  if (isDraft) return { id, name, createdAt, status: 'draft' };
  // Another device can have confirmed or deleted it since it was read.
  return store.getCampaign(id);
}

/** Reads a campaign. When its preparation stopped, it is a draft again. */
export async function loadCampaign(store: StatusStore, id: string): Promise<Campaign | undefined> {
  const campaign = await store.getCampaign(id);
  return campaign && releaseIfStopped(store, campaign);
}

/** What was read of a draft, or the campaign when it is not a draft. */
export type OpenedDraft<T> =
  | { opened: T; campaign?: undefined }
  /** `campaign` is missing only when the last read found no campaign at all. */
  | { opened?: undefined; campaign: LockedCampaign | undefined };

/** How often openDraft() looks for a draft that changes its status all the time. */
const OPEN_TRIES = 3;

/**
 * Opens a draft with `read`, which returns nothing when it finds no draft. That alone never means
 * that the campaign was deleted, because another device can have confirmed it. So the campaign
 * itself is read after that. When it is a draft (again), `read` gets another try. Fails when it is
 * still not clear after a few tries.
 */
export async function openDraft<T extends object>(
  store: StatusStore,
  id: string,
  read: () => Promise<T | undefined>,
): Promise<OpenedDraft<T>> {
  for (let tries = 0; tries < OPEN_TRIES; tries++) {
    const opened = await read();
    if (opened) return { opened };
    const campaign = await loadCampaign(store, id);
    if (campaign?.status !== 'draft') return { campaign };
  }
  throw new Error('The status of the campaign keeps changing.');
}

/** Reads all campaigns. Those whose preparation stopped are drafts again. */
export async function loadCampaigns(store: StatusStore): Promise<Campaign[]> {
  const campaigns = await store.listCampaigns();
  const current = await Promise.all(
    // One campaign that cannot be read again must not hide the others.
    campaigns.map((campaign) => releaseIfStopped(store, campaign).catch(() => campaign)),
  );
  return current.filter((campaign) => campaign !== undefined);
}
