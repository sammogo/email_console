/** Checks what the cloud job reads, because one damaged record must not stop the others. */
import type { BusinessDetails } from '../campaigns/business-details.ts';
import { readCounts, remaining, type CampaignCounts } from '../campaigns/counts.ts';
import { isSame } from '../../shared/is-same.ts';
import { MAX_PICTURES } from '../templates/pictures.ts';
import type { EmailParts } from './build-email.ts';
import type { StoredRecord } from './job-database.ts';
import { JobError } from './job-problem.ts';

export type HeldRecord = Pick<StoredRecord, 'path' | 'updateTime'>;

/** What changes in a campaign, as this run last read or saved it. */
export interface CountedCampaign extends HeldRecord {
  /** The owner can pause or cancel it at any moment. */
  status: unknown;
  counts: CampaignCounts;
}

/** A campaign that was running when this run found it. */
export interface JobCampaign extends CountedCampaign {
  template: EmailParts['template'];
  details: BusinessDetails;
  confirmedAt: Date;
  /** How many pictures the owner confirmed. */
  pictureCount: number;
  /** What an earlier run saved as the reason why nothing is sent. Null when there is none. */
  problem: unknown;
}

export interface JobRecipient {
  customer: EmailParts['customer'];
  attempts: number;
}

export function hasTexts(value: unknown, names: string[]): boolean {
  const fields = (value ?? {}) as Record<string, unknown>;
  return names.every((name) => typeof fields[name] === 'string');
}

/** The part that a campaign and a test email have in common. */
export type FrozenEmail = Pick<JobCampaign, 'template' | 'details' | 'pictureCount'>;

/** Whether the saved email is complete. */
export function hasEmail(data: object): data is FrozenEmail {
  const { template, details, pictureCount } = data as Partial<FrozenEmail>;
  return (
    hasTexts(template, ['subject', 'heading', 'text', 'buttonLabel', 'buttonUrl']) &&
    hasTexts(template!.fallbacks, ['firstName', 'lastName', 'fullName']) &&
    hasTexts(details, ['name', 'address', 'email', 'phone']) &&
    // Without this number, nobody would notice a missing picture.
    Number.isSafeInteger(pictureCount) &&
    pictureCount! >= 0 &&
    pictureCount! <= MAX_PICTURES
  );
}

/** Fails unless every count is there, because otherwise they could never add up to the total. */
export function readExactCounts(data: unknown): CampaignCounts {
  const counts = readCounts(data);
  if (!isSame(counts, data)) throw new JobError('damaged-campaign');
  return counts;
}

/** Fails when the counts are damaged. */
export const readCounted = ({ path, updateTime, data }: StoredRecord): CountedCampaign => ({
  path,
  updateTime,
  status: data['status'],
  counts: readExactCounts(data['counts']),
});

/** Fails when the campaign is damaged. Its pictures are read later, and only when they are needed. */
export function readCampaign(record: StoredRecord): JobCampaign {
  const { data } = record;
  const { confirmedAt, problem = null } = data as Partial<JobCampaign>;
  const counted = readCounted(record);
  if (
    !hasEmail(data) ||
    !(confirmedAt instanceof Date) ||
    // The step that saves the last result also finishes the campaign.
    remaining(counted.counts) <= 0
  ) {
    throw new JobError('damaged-campaign');
  }
  const { template, details, pictureCount } = data;
  return { ...counted, template, details, confirmedAt, pictureCount, problem };
}

/** Returns nothing when the recipient is damaged. */
export function readRecipient({ data }: StoredRecord): JobRecipient | undefined {
  const { attempts } = data;
  if (!hasTexts(data, ['email', 'firstName', 'lastName', 'linkCode'])) return undefined;
  if (!Number.isSafeInteger(attempts)) return undefined;
  return { customer: data as unknown as EmailParts['customer'], attempts: attempts as number };
}
