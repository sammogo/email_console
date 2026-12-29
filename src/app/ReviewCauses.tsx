import type { Review, ReviewCause } from '../modules/campaigns/review.ts';
import { Explanation, nameAndAddress } from './EmailPreview.tsx';
import { explain } from './TemplateProblems.tsx';

/** Lists what blocks a campaign, each with the way to the screen that fixes it. */
export function ReviewCauses({ causes, review }: { causes: ReviewCause[]; review: Review }) {
  return (
    <section aria-label="What stops this campaign" className="error">
      <p>This campaign cannot be sent yet. Please correct this first:</p>
      <ul>
        {causes.map((cause) => (
          <li key={JSON.stringify(cause)}>
            <Cause cause={cause} review={review} />
          </li>
        ))}
      </ul>
    </section>
  );
}

const groupsThat = (count: number, what: string) =>
  `${count.toLocaleString('en-US')} ${count === 1 ? 'group' : 'groups'} that you ${what} ${count === 1 ? 'was' : 'were'} deleted.`;

function Cause({ cause, review }: { cause: ReviewCause; review: Review }) {
  const { draft, workedOut } = review;
  const inCampaign = (link: string) => <a href={`#/campaigns/${draft.id}`}>{link}</a>;
  switch (cause.kind) {
    case 'no-name':
      return <>The campaign has no name. {inCampaign('Enter a name')}</>;
    case 'no-template':
      return <>No template is chosen. {inCampaign('Choose a template')}</>;
    case 'template-deleted':
      return (
        <>The template of this campaign was deleted. {inCampaign('Choose another template')}</>
      );
    case 'excluded-group-deleted':
      return (
        <>
          {groupsThat(cause.count, 'left out')} The former members could now receive this campaign.{' '}
          {inCampaign('Check the groups to leave out')}
        </>
      );
    case 'chosen-group-deleted':
      return (
        <>
          {groupsThat(cause.count, 'chose')} {inCampaign('Check the chosen groups')}
        </>
      );
    case 'no-recipients':
      return (
        <>
          {workedOut.skipped.length > 0
            ? 'Every customer that you chose is skipped, so nobody would receive this campaign. The reasons are below.'
            : 'Nobody would receive this campaign.'}{' '}
          {inCampaign('Choose the recipients')}
        </>
      );
    case 'sending-account':
      return (
        <>
          {cause.check.reason} {cause.check.nextStep}{' '}
          <a href="#/settings">Sending account in Settings</a>
        </>
      );
    case 'template-problem':
      return (
        <>
          {explain(cause.problem)} <EditTemplate id={draft.templateId} />
        </>
      );
    case 'email-problem':
      return <EmailCause {...cause} templateId={draft.templateId} />;
  }
}

const EditTemplate = ({ id }: { id: string }) => (
  <a href={`#/templates/${id}`}>Edit the template</a>
);

function EmailCause({
  problem,
  customer,
  templateId,
}: Extract<ReviewCause, { kind: 'email-problem' }> & { templateId: string }) {
  const { kind } = problem;
  const text = <Explanation problem={problem} />;
  // It already has a link to the settings.
  if (kind === 'incomplete-details') return text;
  if (kind === 'invalid-site-address') {
    // No screen can fix this.
    return (
      <>{text} Open the Email Console at its usual web address, or ask the person who set it up.</>
    );
  }
  const isInCustomer = kind === 'invalid-recipient' || kind === 'invalid-link-code';
  return (
    <>
      {text} {/* These are not the same for everyone. */}
      {(isInCustomer || kind === 'empty') && customer && (
        <>
          The first customer with this problem:{' '}
          <a href={`#/customers/${customer.id}`}>{nameAndAddress(customer)}</a>{' '}
        </>
      )}
      {!isInCustomer && <EditTemplate id={templateId} />}
    </>
  );
}
