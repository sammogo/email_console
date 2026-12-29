/** Checks what the cloud job reads, because one damaged record must not stop the others. */
import type { BusinessDetails } from '../campaigns/business-details.ts';
import { readCounts, remaining, type CampaignCounts } from '../campaigns/counts.ts';
import { isSame } from '../../shared/is-same.ts';
import type { EmailParts } from './build-email.ts';
import type { StoredRecord } from './job-database.ts';
import { JobError } from './job-problem.ts';

export type HeldRecord = Pick<StoredRecord, 'path' | 'updateTime'>;

/** A running campaign. Its time and counts change with every result that is saved. */
export interface JobCampaign extends HeldRecord {
  counts: CampaignCounts;
  template: EmailParts['template'];
  details: BusinessDetails;
  confirmedAt: Date;
}

export interface JobRecipient {
  customer: EmailParts['customer'];
  attempts: number;
}

function hasTexts(value: unknown, names: string[]): boolean {
  const fields = (value ?? {}) as Record<string, unknown>;
  return names.every((name) => typeof fields[name] === 'string');
}

/** Fails unless every count is there, because otherwise they could never add up to the total. */
export function readExactCounts(data: unknown): CampaignCounts {
  const counts = readCounts(data);
  if (!isSame(counts, data)) throw new JobError('damaged-campaign');
  return counts;
}

/** Fails when the campaign is damaged, or when the job cannot send its email completely. */
export function readCampaign({ path, updateTime, data }: StoredRecord): JobCampaign {
  const { template, details, confirmedAt, pictureCount } = data as Partial<JobCampaign> & {
    pictureCount?: unknown;
  };
  const counts = readExactCounts(data['counts']);
  if (
    !hasTexts(template, ['subject', 'heading', 'text', 'buttonLabel', 'buttonUrl']) ||
    !hasTexts(template!.fallbacks, ['firstName', 'lastName', 'fullName']) ||
    !hasTexts(details, ['name', 'address', 'email', 'phone']) ||
    !(confirmedAt instanceof Date) ||
    // The step that saves the last result also finishes the campaign.
    remaining(counts) <= 0 ||
    typeof pictureCount !== 'number'
  ) {
    throw new JobError('damaged-campaign');
  }
  // EC-044 sends them. Until then, nobody may get the email without them.
  if (pictureCount !== 0) throw new JobError('campaign-with-pictures');
  return { path, updateTime, counts, template: template!, details: details!, confirmedAt };
}

/** Returns nothing when the recipient is damaged. */
export function readRecipient({ data }: StoredRecord): JobRecipient | undefined {
  const { attempts } = data;
  if (!hasTexts(data, ['email', 'firstName', 'lastName', 'linkCode'])) return undefined;
  if (!Number.isSafeInteger(attempts)) return undefined;
  return { customer: data as unknown as EmailParts['customer'], attempts: attempts as number };
}
