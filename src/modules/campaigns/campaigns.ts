/** Campaigns with their status, also after they are confirmed. */
import type { CampaignCounts } from './counts.ts';

interface AnyCampaign {
  id: string;
  /** Can be empty. */
  name: string;
  createdAt: Date;
}

/** A campaign that was confirmed. Nobody can change its email or recipients any more. */
export interface ConfirmedCampaign extends AnyCampaign {
  status: 'running';
  /** The attempt that saved it. */
  attemptId: string;
  counts: CampaignCounts;
  /** As it was confirmed, so names are not filled in. */
  subject: string;
  confirmedBy: string;
  confirmedAt: Date;
}

export type Campaign =
  | (AnyCampaign & { status: 'draft' })
  /** Its recipients are being saved. The cloud job does not look at it yet. */
  | (AnyCampaign & { status: 'preparing'; attemptId: string })
  | ConfirmedCampaign;

/** She can look at it, but not change it. */
export type LockedCampaign = Exclude<Campaign, { status: 'draft' }>;

export interface StatusStore {
  getCampaign(id: string): Promise<Campaign | undefined>;
  /** Reads all campaigns, in any order. */
  listCampaigns(): Promise<Campaign[]>;
  /**
   * Makes a draft again of a campaign that was being prepared without progress for 5 minutes. The
   * database decides this with its own clock, and refuses it earlier. Returns false, and changes
   * nothing, when the campaign is not being prepared any more.
   */
  releaseStopped(id: string): Promise<boolean>;
}

async function releaseIfStopped(store: StatusStore, campaign: Campaign): Promise<Campaign> {
  if (campaign.status !== 'preparing') return campaign;
  // A failure also means that it stays as it is. The free limit for saving can be used up while
  // reading still works, and then the owner must be able to see her campaigns.
  const isDraft = await store.releaseStopped(campaign.id).catch(() => false);
  const { id, name, createdAt } = campaign;
  return isDraft ? { id, name, createdAt, status: 'draft' } : campaign;
}

/** Reads a campaign. When its preparation stopped, it is a draft again. */
export async function loadCampaign(store: StatusStore, id: string): Promise<Campaign | undefined> {
  const campaign = await store.getCampaign(id);
  return campaign && releaseIfStopped(store, campaign);
}

/** Reads all campaigns. Those whose preparation stopped are drafts again. */
export async function loadCampaigns(store: StatusStore): Promise<Campaign[]> {
  const campaigns = await store.listCampaigns();
  return Promise.all(campaigns.map((campaign) => releaseIfStopped(store, campaign)));
}
