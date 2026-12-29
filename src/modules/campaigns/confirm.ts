/**
 * Freezes a reviewed campaign, so that the cloud job can send it. A mistake here sends something
 * that the owner did not approve.
 *
 * Saving takes several steps, and can stop after each of them. So every attempt has its own ID, and
 * the campaign is "preparing" until all recipients are saved. The last step makes it "running", and
 * the cloud job looks only at those. The database refuses each step of an attempt that is no longer
 * the current one.
 */
import { toHex } from '../../shared/hex.ts';
import { inSteps } from '../../shared/in-steps.ts';
import { isSame } from '../../shared/is-same.ts';
import type { Customer } from '../contacts/customers.ts';
import type { RandomBytes } from '../suppression/link-code.ts';
import type { Template, TemplateWithPictures } from '../templates/templates.ts';
import type { BusinessDetails } from './business-details.ts';
import { loadCampaign, type Campaign, type LockedCampaign, type StatusStore } from './campaigns.ts';
import { newCounts, type CampaignCounts } from './counts.ts';
import type { Draft, DraftContent, DraftStore } from './drafts.ts';
import { checkReview, loadReview, type Review, type ReviewServices } from './review.ts';

/** One entry of the frozen list. Its ID is the customer's, so nobody can be in it twice. */
export interface Recipient extends Pick<
  Customer,
  'id' | 'email' | 'firstName' | 'lastName' | 'linkCode' | 'neutralGreeting'
> {
  status: 'waiting';
  /** How often the cloud job tried to send. */
  attempts: number;
}

/** What is copied into the campaign, so that later changes elsewhere do not matter. */
export interface FrozenContent {
  template: Omit<Template, 'id'>;
  details: BusinessDetails;
  counts: CampaignCounts;
  /** The approved address in lower-case letters. */
  confirmedBy: string;
}

/**
 * Every step is saved completely or not at all. Doing the same step again changes nothing more. A
 * step returns false, and saves nothing, when this attempt is no longer the current one.
 */
export interface AttemptStore extends StatusStore {
  /** Starts to prepare a draft, unless `isUnchanged` refuses the draft as it is now. */
  startAttempt(
    id: string,
    attemptId: string,
    isUnchanged: (draft: Draft) => boolean,
  ): Promise<'started' | 'changed' | 'not-a-draft'>;
  /** Everybody in the list, also those that a stopped attempt left there. */
  listRecipientIds(id: string): Promise<string[]>;
  /** Handles at most RECIPIENTS_PER_STEP entries together. */
  changeRecipients(
    id: string,
    attemptId: string,
    change: { save: Recipient[]; remove: string[] },
  ): Promise<boolean>;
  /** The last step. From then on, the cloud job sends the campaign. */
  finishAttempt(id: string, attemptId: string, content: FrozenContent): Promise<boolean>;
  /** Removes entries of stopped attempts from a draft. Does nothing when it is not a draft. */
  removeLeftovers(id: string, customerIds: string[]): Promise<void>;
}

export interface ConfirmServices extends ReviewServices {
  campaigns: ReviewServices['campaigns'] & AttemptStore;
  randomBytes: RandomBytes;
}

/** Firestore saves at most 500 entries in one step, and one of them is the campaign. */
export const RECIPIENTS_PER_STEP = 400;

export type ReviewChange =
  | 'campaign'
  | 'template'
  | 'details'
  | 'recipients'
  | 'sending-account'
  /** Something else that stops the campaign, such as a group that was deleted. */
  | 'blocked';

export type ConfirmResult =
  | { status: 'confirmed' }
  /** The review is too old, or something in it blocks sending. Nothing was saved. */
  | { status: 'refused' }
  /** Something is not as in the review any more. Nothing was saved. */
  | { status: 'changed'; changes: ReviewChange[] }
  /** It is not this attempt's any more. `campaign` is how it is now, or missing when deleted. */
  | { status: 'elsewhere'; campaign: Campaign | undefined }
  /** Nothing is sent. If the preparation had begun, the campaign becomes a draft again later. */
  | { status: 'stopped'; error: unknown }
  /** The last step may have been saved, and the status could not be read. */
  | { status: 'uncertain' };

/** A review, or the campaign when it is not a draft. */
export type OpenedReview =
  | { review: Review; campaign?: undefined }
  | { review?: undefined; campaign: LockedCampaign | undefined };

/** Loads a review. When an earlier attempt stopped, the campaign first becomes a draft again. */
export async function openReview(services: ConfirmServices, id: string): Promise<OpenedReview> {
  const review = await loadReview(services, id);
  if (review) return { review };
  const campaign = await loadCampaign(services.campaigns, id);
  if (campaign?.status !== 'draft') return { campaign };
  const second = await loadReview(services, id);
  return second ? { review: second } : { campaign: undefined };
}

/**
 * Saves exactly what the owner saw. It first reads everything again, but only to compare it. When
 * something is different, she must look at a new review.
 */
export async function confirmCampaign(
  services: ConfirmServices,
  review: Review,
  confirmedBy: string,
): Promise<ConfirmResult> {
  const { campaigns, clock, randomBytes } = services;
  const { id } = review.draft;
  const { template } = review;
  if (!template || !checkReview(review, clock.now()).mayConfirm) return { status: 'refused' };
  const now = await openReview(services, id);
  if (!now.review) return { status: 'elsewhere', campaign: now.campaign };
  const changes = changesBetween(review, now.review, clock.now());
  if (changes.length > 0) return { status: 'changed', changes };

  const attemptId = toHex(randomBytes(16));
  const recipients = review.workedOut.recipients.map(toRecipient);
  try {
    const started = await campaigns.startAttempt(id, attemptId, (draft) =>
      isSame(contentOf(draft), contentOf(review.draft)),
    );
    if (started === 'changed') return { status: 'changed', changes: ['campaign'] };
    if (started === 'not-a-draft' || !(await saveList(campaigns, id, attemptId, recipients))) {
      return { status: 'elsewhere', campaign: await campaigns.getCampaign(id) };
    }
  } catch (error) {
    return { status: 'stopped', error };
  }

  // EC-044 copies the pictures here, as a part of this attempt and before the last step.

  return finish(campaigns, id, attemptId, {
    template: withoutId(template),
    details: review.details,
    counts: newCounts(recipients.length),
    confirmedBy: confirmedBy.toLowerCase(),
  });
}

/** Makes the list equal to `recipients`. Returns false when another attempt took over. */
async function saveList(
  campaigns: AttemptStore,
  id: string,
  attemptId: string,
  recipients: Recipient[],
): Promise<boolean> {
  const wanted = new Set(recipients.map((recipient) => recipient.id));
  // Nobody else can add to the list since this attempt started, so this finds all leftovers.
  const leftovers = (await campaigns.listRecipientIds(id)).filter((one) => !wanted.has(one));
  const steps = [
    ...inSteps(leftovers, RECIPIENTS_PER_STEP).map((remove) => ({ remove, save: [] })),
    ...inSteps(recipients, RECIPIENTS_PER_STEP).map((save) => ({ remove: [], save })),
  ];
  for (const step of steps) {
    if (!(await campaigns.changeRecipients(id, attemptId, step))) return false;
  }
  return true;
}

async function finish(
  campaigns: AttemptStore,
  id: string,
  attemptId: string,
  content: FrozenContent,
): Promise<ConfirmResult> {
  let failure: { error: unknown } | undefined;
  try {
    if (await campaigns.finishAttempt(id, attemptId, content)) return { status: 'confirmed' };
  } catch (error) {
    // It can be saved although the answer was lost, so only the campaign itself can tell.
    failure = { error };
  }
  let campaign: Campaign | undefined;
  try {
    campaign = await campaigns.getCampaign(id);
  } catch {
    return { status: 'uncertain' };
  }
  const isMine = campaign && 'attemptId' in campaign && campaign.attemptId === attemptId;
  if (isMine && campaign?.status === 'running') return { status: 'confirmed' };
  if (isMine && failure) return { status: 'stopped', ...failure };
  return { status: 'elsewhere', campaign };
}

/** Deletes a draft, with the names and addresses that a stopped attempt left in it. */
export async function deleteDraft(
  campaigns: Pick<DraftStore, 'removeDraft'> &
    Pick<AttemptStore, 'listRecipientIds' | 'removeLeftovers'>,
  id: string,
): Promise<void> {
  const leftovers = await campaigns.listRecipientIds(id);
  for (const step of inSteps(leftovers, RECIPIENTS_PER_STEP)) {
    await campaigns.removeLeftovers(id, step);
  }
  await campaigns.removeDraft(id);
}

const toRecipient = (customer: Customer): Recipient => ({
  id: customer.id,
  email: customer.email,
  firstName: customer.firstName,
  lastName: customer.lastName,
  linkCode: customer.linkCode,
  // The database refuses a field that is undefined.
  ...(customer.neutralGreeting && { neutralGreeting: true }),
  status: 'waiting',
  attempts: 0,
});

const withoutId = ({ template: { id: _id, ...content } }: TemplateWithPictures) => content;

/** Only what the owner can change. */
const contentOf = ({ name, templateId, audience }: Draft): DraftContent => ({
  name,
  templateId,
  audience,
});

/** The parts of a review that will be saved or that decide who sends. */
function partsOf({ draft, template, details, workedOut, sending }: Review) {
  return {
    campaign: contentOf(draft),
    // Saving a template without a change only gives it a new time.
    template: template && {
      ...template,
      template: { ...template.template, updatedAt: undefined },
    },
    details,
    // They come in no special order.
    recipients: Object.fromEntries(
      workedOut.recipients.map((customer) => [customer.id, toRecipient(customer)]),
    ),
    'sending-account': 'sender' in sending ? sending.sender.id : undefined,
  };
}

function changesBetween(seen: Review, current: Review, now: Date): ReviewChange[] {
  const before = partsOf(seen);
  const after = partsOf(current);
  const names = Object.keys(before) as (keyof typeof before)[];
  const changes: ReviewChange[] = names.filter((name) => !isSame(before[name], after[name]));
  if (changes.length === 0 && !checkReview(current, now).mayConfirm) return ['blocked'];
  return changes;
}
