/** What happened to the recipients of a confirmed campaign so far. */
export interface CampaignCounts {
  total: number;
  sent: number;
  failed: number;
  uncertain: number;
  skipped: number;
}

export interface CampaignStore {
  /** The counts of every campaign that is being sent now. */
  runningCounts(): Promise<CampaignCounts[]>;
  /** The counts of every campaign that the owner paused. */
  pausedCounts(): Promise<CampaignCounts[]>;
}

/** The counts of a campaign that was just confirmed. */
export const newCounts = (total: number): CampaignCounts => ({
  total,
  sent: 0,
  failed: 0,
  uncertain: 0,
  skipped: 0,
});

/** Checks the saved counts. A missing or strange number counts as 0. */
export function readCounts(data: unknown): CampaignCounts {
  const saved = (data ?? {}) as Partial<Record<keyof CampaignCounts, unknown>>;
  const read = (name: keyof CampaignCounts) => {
    const value = saved[name];
    return typeof value === 'number' ? value : 0;
  };
  return {
    total: read('total'),
    sent: read('sent'),
    failed: read('failed'),
    uncertain: read('uncertain'),
    skipped: read('skipped'),
  };
}

export const remaining = ({ total, sent, failed, uncertain, skipped }: CampaignCounts): number =>
  total - sent - failed - uncertain - skipped;

const remainingInAll = (all: CampaignCounts[]): number =>
  all.reduce((sum, counts) => sum + remaining(counts), 0);

/** How many emails the running campaigns still have to send together. Paused ones hold up nobody. */
export const remainingInRunning = async (campaigns: CampaignStore): Promise<number> =>
  remainingInAll(await campaigns.runningCounts());

/** How many emails would be sent if the owner resumed all paused campaigns. */
export const remainingInPaused = async (campaigns: CampaignStore): Promise<number> =>
  remainingInAll(await campaigns.pausedCounts());
