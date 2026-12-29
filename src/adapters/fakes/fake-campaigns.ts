import type { CampaignCounts, CampaignStore } from '../../modules/campaigns/counts.ts';
import { fakeError } from './fake-error.ts';

/** Keeps the counts of running campaigns in memory, and can imitate a lost connection. */
export class FakeCampaigns implements CampaignStore {
  offline = false;
  /** Counts the documents that were read. */
  reads = 0;
  running: CampaignCounts[] = [];

  runningCounts(): Promise<CampaignCounts[]> {
    if (this.offline) return Promise.reject(fakeError('unavailable', 'No connection.'));
    this.reads += this.running.length;
    return Promise.resolve([...this.running]);
  }
}
