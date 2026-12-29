/** A campaign that the owner prepares. It can be incomplete, and nothing is sent from it. */
import type { Clock } from '../../shared/clock.ts';
import { toHex } from '../../shared/hex.ts';
import type { RandomBytes } from '../suppression/link-code.ts';
import type { Audience } from './recipients.ts';

export interface DraftContent {
  /** Only for the owner. It can be empty and never appears in the email. */
  name: string;
  /** Empty while no template is chosen. The template can be deleted later. */
  templateId: string;
  audience: Audience;
}

export interface Draft extends DraftContent {
  id: string;
  /** The approved address in lower-case letters. */
  createdBy: string;
  createdAt: Date;
}

/** A campaign that is no longer a draft counts as missing here, and is never changed. */
export interface DraftStore {
  /** Doing this again with the same ID changes that draft, and does not make a second one. */
  addDraft(draft: Draft): Promise<void>;
  getDraft(id: string): Promise<Draft | undefined>;
  /** Reads all drafts, in any order. */
  listDrafts(): Promise<Draft[]>;
  /** The last save wins. Returns false, and saves nothing, when the draft is missing. */
  replaceDraft(id: string, content: DraftContent): Promise<boolean>;
  /** Does nothing when the draft is already gone. */
  removeDraft(id: string): Promise<void>;
}

export interface DraftServices {
  campaigns: DraftStore;
  clock: Clock;
  randomBytes: RandomBytes;
}

export type DraftProblem = 'name-too-long' | 'too-many-customers';
/** "missing" means that it was deleted or confirmed meanwhile, so nothing was saved. */
export type SaveDraftResult = 'saved' | 'missing' | DraftProblem;

/** The database rules have the same limits. */
const MAX_NAME_LENGTH = 100;
const MAX_SELECTED = 1_500;

export const EMPTY_DRAFT: DraftContent = {
  name: '',
  templateId: '',
  audience: {
    everyone: false,
    groupIds: [],
    customerIds: [],
    linkCodes: [],
    excludedGroupIds: [],
  },
};

export const campaignName = ({ name }: Pick<DraftContent, 'name'>): string =>
  name || 'Untitled campaign';

/** Make one ID per new campaign, and keep it when saving is tried again. */
export const newCampaignId = (randomBytes: RandomBytes): string => toHex(randomBytes(16));

const cleanName = (typed: string) => typed.trim().replace(/\s+/g, ' ');

/** What prevents saving. An incomplete draft is not a problem. */
export function draftProblem({ name, audience }: DraftContent): DraftProblem | undefined {
  if (cleanName(name).length > MAX_NAME_LENGTH) return 'name-too-long';
  return audience.customerIds.length > MAX_SELECTED ? 'too-many-customers' : undefined;
}

export async function createDraft(
  { campaigns, clock }: Pick<DraftServices, 'campaigns' | 'clock'>,
  { id, createdBy }: Pick<Draft, 'id' | 'createdBy'>,
  typed: DraftContent,
): Promise<SaveDraftResult> {
  const problem = draftProblem(typed);
  if (problem) return problem;
  await campaigns.addDraft({
    ...typed,
    name: cleanName(typed.name),
    id,
    createdBy: createdBy.toLowerCase(),
    createdAt: clock.now(),
  });
  return 'saved';
}

export async function changeDraft(
  { campaigns }: Pick<DraftServices, 'campaigns'>,
  id: string,
  typed: DraftContent,
): Promise<SaveDraftResult> {
  const problem = draftProblem(typed);
  if (problem) return problem;
  const content = { ...typed, name: cleanName(typed.name) };
  return (await campaigns.replaceDraft(id, content)) ? 'saved' : 'missing';
}

/** True when somebody is chosen. An excluded group alone chooses nobody. */
export const hasRecipients = ({ everyone, groupIds, customerIds }: Audience): boolean =>
  everyone || groupIds.length > 0 || customerIds.length > 0;

/** What still exists in the database. */
export interface Existing {
  templates: { id: string }[];
  groups: { id: string }[];
}

export interface DeletedParts {
  template: boolean;
  /** At least one of the chosen groups. */
  chosenGroup: boolean;
  /** At least one of the excluded groups. Its former members could now receive the campaign. */
  excludedGroup: boolean;
}

/** Which parts of a draft were deleted since they were chosen. */
export function deletedParts(
  { templateId, audience }: DraftContent,
  { templates, groups }: Existing,
): DeletedParts {
  const isGone = (groupId: string) => !groups.some(({ id }) => id === groupId);
  return {
    template: templateId !== '' && !templates.some(({ id }) => id === templateId),
    chosenGroup: audience.groupIds.some(isGone),
    excludedGroup: audience.excludedGroupIds.some(isGone),
  };
}

/** True when the draft is filled in and nothing in it was deleted. */
export function isReadyForReview(content: DraftContent, existing: Existing): boolean {
  const deleted = deletedParts(content, existing);
  return (
    cleanName(content.name) !== '' &&
    content.templateId !== '' &&
    hasRecipients(content.audience) &&
    draftProblem(content) === undefined &&
    !Object.values(deleted).includes(true)
  );
}
