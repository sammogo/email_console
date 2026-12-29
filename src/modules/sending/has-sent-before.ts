import { newCounts, readCounts } from '../campaigns/counts.ts';
import { isSame } from '../../shared/is-same.ts';
import type { JobDatabase } from './job-database.ts';
import { TEST_EMAILS } from './job-test-email.ts';

/** A campaign with one of these may have sent some of its emails. */
const STARTED = ['running', 'paused', 'cancelled'];
/** A test with one of these may have reached Gmail. */
const TRIED = ['sending', 'sent', 'uncertain', 'failed'];

/**
 * Whether the campaigns and tests show that the job may have sent an email at any time. The job needs
 * this only when `worker/state` is missing, which is normal once: before its very first email.
 */
export function hasSentBefore(database: JobDatabase): boolean {
  const find = (collection: string, status: string, limit: number) =>
    database.find({ collection, field: 'status', is: status, limit });
  if (find('campaigns', 'finished', 1).length > 0) return true;
  if (TRIED.some((status) => find(TEST_EMAILS, status, 1).length > 0)) return true;
  const started = STARTED.flatMap((status) => find('campaigns', status, 100));
  return started.some(({ path, data: { counts } }) => {
    const { total, skipped } = readCounts(counts);
    // Nobody sent an email to those who were skipped.
    const isUnsent = isSame(counts, { ...newCounts(total), skipped });
    return !isUnsent || find(`${path}/recipients`, 'sending', 1).length > 0;
  });
}
