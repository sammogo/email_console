import { newCounts, readCounts } from '../campaigns/counts.ts';
import { isSame } from '../../shared/is-same.ts';
import type { JobDatabase } from './job-database.ts';

/**
 * Whether the campaigns show that the job may have sent an email at any time. The job needs this
 * only when `worker/state` is missing, which is normal once: in its very first run with a campaign.
 */
export function hasSentBefore(database: JobDatabase): boolean {
  const find = (collection: string, status: string, limit: number) =>
    database.find({ collection, field: 'status', is: status, limit });
  if (find('campaigns', 'finished', 1).length > 0) return true;
  return find('campaigns', 'running', 100).some(({ path, data: { counts } }) => {
    const { total, skipped } = readCounts(counts);
    // Nobody sent an email to those who were skipped.
    const isUnsent = isSame(counts, { ...newCounts(total), skipped });
    return !isUnsent || find(`${path}/recipients`, 'sending', 1).length > 0;
  });
}
