/** The last look before a campaign is sent. A mistake here lets a wrong campaign through. */
import type { Customer } from '../contacts/customers.ts';
import { buildEmail, problemGroup, type EmailProblem } from '../sending/build-email.ts';
import { estimateFinish, type DailyLimitServices } from '../sending/daily-limit.ts';
import { EXAMPLE_CUSTOMER } from '../sending/preview-email.ts';
import {
  loadSendingAccounts,
  type SenderServices,
  type SendingCheck,
} from '../sending/sending-account.ts';
import type { Fallbacks } from '../templates/name-fields.ts';
import { partsToReplace } from '../templates/starter-templates.ts';
import {
  checkTemplate,
  EMPTY_TEMPLATE,
  type TemplateProblem,
  type TemplateStore,
  type TemplateWithPictures,
} from '../templates/templates.ts';
import type { BusinessDetails, BusinessServices } from './business-details.ts';
import { remainingInRunning, type CampaignStore } from './counts.ts';
import type { Draft, DraftStore } from './drafts.ts';
import { workOutRecipients, type RecipientServices, type WorkedOut } from './recipients.ts';

export interface ReviewServices
  extends BusinessServices, DailyLimitServices, RecipientServices, SenderServices {
  campaigns: CampaignStore & DraftStore;
  templates: TemplateStore;
  siteAddress: string;
}

/**
 * Everything that the owner saw, as it was read. Confirming saves exactly this. It reads everything
 * again only to compare it, and saves nothing when something is different by then.
 */
export interface Review {
  /** When the reading began, so everything here is at least as new. */
  reviewedAt: Date;
  draft: Draft;
  /** Missing when none is chosen or when it was deleted. */
  template: TemplateWithPictures | undefined;
  details: BusinessDetails;
  siteAddress: string;
  workedOut: WorkedOut;
  sending: SendingCheck;
  dailyLimit: number;
  /** How many emails of running campaigns are sent before this one. */
  waitingFirst: number;
  /** Missing without recipients. */
  finish: Date | undefined;
}

export type ReviewCause =
  | { kind: 'no-name' | 'no-template' | 'template-deleted' | 'no-recipients' }
  /** The former members of an excluded group could receive the campaign. */
  | { kind: 'chosen-group-deleted' | 'excluded-group-deleted'; count: number }
  | {
      kind: 'sending-account';
      check: Extract<SendingCheck, { status: 'none-chosen' | 'not-connected' }>;
    }
  | { kind: 'template-problem'; problem: TemplateProblem }
  /** `customer` is the first recipient whose email has this problem, if there are recipients. */
  | { kind: 'email-problem'; problem: EmailProblem; customer: Customer | undefined };

export interface ReviewCheck {
  /** Everything that blocks sending. */
  causes: ReviewCause[];
  /** Parts such as "[product name]" that customers would read. They block nothing. */
  partsToReplace: string[];
  /** The review must be refreshed before confirming. */
  isOld: boolean;
  mayConfirm: boolean;
}

const VALID_FOR = 15 * 60_000;

/**
 * Reads everything once. Returns nothing when the draft is missing. Fails when anything could not be
 * read, so a review is never incomplete.
 */
export async function loadReview(
  services: ReviewServices,
  id: string,
): Promise<Review | undefined> {
  const { business, campaigns, clock, customers, dailyLimit, siteAddress, templates } = services;
  const reviewedAt = clock.now();
  // Counting comes first, because only it reliably reports that the free limit is used up.
  await customers.count();
  const draft = await campaigns.getDraft(id);
  if (!draft) return undefined;
  const [template, details, workedOut, { check }, limit, waitingFirst] = await Promise.all([
    // The database refuses to look up an empty ID.
    draft.templateId ? templates.getWithPictures(draft.templateId) : undefined,
    business.get(),
    workOutRecipients(services, draft.audience),
    loadSendingAccounts(services),
    dailyLimit.get(),
    remainingInRunning(campaigns),
  ]);
  const emails = workedOut.recipients.length;
  return {
    reviewedAt,
    draft,
    template,
    details,
    siteAddress,
    workedOut,
    sending: check,
    dailyLimit: limit,
    waitingFirst,
    finish: estimateFinish({ emails, waitingFirst, limit, now: reviewedAt }),
  };
}

/**
 * True after more than 15 minutes, so a review of exactly 15 minutes is still valid. A review from
 * the future is old too: the clock of this device was changed, so its real age is not known.
 */
export function isReviewOld({ reviewedAt }: Pick<Review, 'reviewedAt'>, now: Date): boolean {
  const age = now.getTime() - reviewedAt.getTime();
  return age < 0 || age > VALID_FOR;
}

/** The only answer to "may this be confirmed?". Ask again at the moment of confirming. */
export function checkReview(review: Review, now: Date): ReviewCheck {
  const { draft, template, workedOut, sending } = review;
  const { missing, recipients } = workedOut;
  const deletedIn = (groupIds: string[]) =>
    missing.groupIds.filter((id) => groupIds.includes(id)).length;
  const excludedDeleted = deletedIn(draft.audience.excludedGroupIds);
  const chosenDeleted = deletedIn(draft.audience.groupIds);

  const causes: ReviewCause[] = [];
  if (!draft.name) causes.push({ kind: 'no-name' });
  if (!template) causes.push({ kind: draft.templateId ? 'template-deleted' : 'no-template' });
  if (excludedDeleted > 0) causes.push({ kind: 'excluded-group-deleted', count: excludedDeleted });
  if (chosenDeleted > 0) causes.push({ kind: 'chosen-group-deleted', count: chosenDeleted });
  if (recipients.length === 0) causes.push({ kind: 'no-recipients' });
  if (sending.status === 'none-chosen' || sending.status === 'not-connected') {
    causes.push({ kind: 'sending-account', check: sending });
  }
  causes.push(...contentCauses(review));

  const isOld = isReviewOld(review, now);
  return {
    causes,
    partsToReplace: template ? partsToReplace(template.template, template.pictures) : [],
    isOld,
    mayConfirm: causes.length === 0 && !isOld,
  };
}

/** Stands in for a missing template, so that the other problems are still found. */
const ANY_TEMPLATE = { ...EMPTY_TEMPLATE, name: 'Any', subject: 'Any', text: 'Any' };

/** What is wrong with the template, and what else buildEmail() would refuse. Each comes once. */
function contentCauses({ template, details, siteAddress, workedOut }: Review): ReviewCause[] {
  const content = template?.template ?? ANY_TEMPLATE;
  const inTemplate = checkTemplate(content);
  const isKnown = (problem: EmailProblem) =>
    inTemplate.some((known) =>
      problem.kind === 'invalid-button-address'
        ? known.kind === 'no-button-address' || known.kind === 'invalid-address'
        : JSON.stringify(known) === JSON.stringify(problem),
    );

  const inEmails = new Map<string, ReviewCause>();
  const collect = (customer?: Customer) => {
    const result = buildEmail({
      template: content,
      pictures: template?.pictures ?? [],
      customer: customer ?? EXAMPLE_CUSTOMER,
      details,
      siteAddress,
    });
    if (result.status === 'built') return;
    for (const problem of result.problems) {
      const key = JSON.stringify(problem);
      if (isKnown(problem) || inEmails.has(key)) continue;
      inEmails.set(key, { kind: 'email-problem', problem, customer });
    }
  };
  const examples = differentRecipients(workedOut.recipients, content.fallbacks);
  if (examples.length === 0) collect();
  for (const customer of examples) collect(customer);
  return [
    ...inTemplate.map((problem) => ({ kind: 'template-problem' as const, problem })),
    ...inEmails.values(),
  ];
}

/**
 * The first recipient of each group that can have other problems. For example, the subject
 * "{{firstName}}" is empty only without a first name. Making every email would keep a phone busy.
 */
function differentRecipients(recipients: Customer[], fallbacks: Fallbacks): Customer[] {
  const groups = new Map<string, Customer>();
  for (const customer of recipients) {
    const group = problemGroup(customer, fallbacks);
    if (!groups.has(group)) groups.set(group, customer);
  }
  return [...groups.values()];
}
