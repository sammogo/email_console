/**
 * Whose "sending" was saved. When a run stops before it saves the result, she stays "sending". A
 * running campaign is searched for her, but a paused or cancelled one is not. So `worker/state`
 * remembers her too.
 */
import type { HeldRecord } from './job-campaign.ts';
import type { StoredRecord } from './job-database.ts';

/** A recipient with her update time before "sending" was saved, which is different for each try. */
export type StartedEmail = HeldRecord;

/** A test email is not one of these, because the job always finds the open tests. */
export const isRecipient = (path: string): boolean =>
  /^campaigns\/[^/]+\/recipients\/[^/]+$/.test(path);

/** The path of the campaign that a recipient belongs to. */
export const campaignOf = (path: string): string => path.split('/recipients/')[0]!;

/** Leaves out damaged entries, because reading one of them could fail in every run. */
export function readStarted(state: StoredRecord | undefined): StartedEmail[] {
  const saved = state?.data['started'];
  if (!Array.isArray(saved)) return [];
  return (saved as (Partial<StartedEmail> | null)[]).flatMap((one) => {
    const { path, updateTime } = one ?? {};
    const isWhole = typeof path === 'string' && isRecipient(path) && typeof updateTime === 'string';
    return isWhole ? [{ path, updateTime }] : [];
  });
}
