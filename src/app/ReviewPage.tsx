import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { confirmCampaign, openReview, type ConfirmServices } from '../modules/campaigns/confirm.ts';
import { campaignName } from '../modules/campaigns/drafts.ts';
import {
  checkReview,
  isReviewOld,
  type Review,
  type ReviewCheck,
} from '../modules/campaigns/review.ts';
import type { Customer } from '../modules/contacts/customers.ts';
import { EXAMPLE_CUSTOMER, previewEmail } from '../modules/sending/preview-email.ts';
import type { TemplateWithPictures } from '../modules/templates/templates.ts';
import type { Clock } from '../shared/clock.ts';
import { campaignAddress } from './campaign-template-address.ts';
import { ConfirmOutcome, type NotConfirmed } from './ConfirmOutcome.tsx';
import { PAGE_SIZE } from './customer-pages.ts';
import { nameAndAddress } from './EmailPreview.tsx';
import { MissingCustomers } from './MissingCustomers.tsx';
import { ErrorMessage } from './parts.tsx';
import { ReviewCauses } from './ReviewCauses.tsx';
import { ShownCampaign } from './ShownCampaign.tsx';
import { PHONE_WIDTH, senderLine, ShownEmail, WidthChoice } from './ShownEmail.tsx';
import { byReason } from './skip-reasons.ts';
import { useAction } from './use-action.ts';
import { useIsOpen } from './use-is-open.ts';
import { useTask } from './use-task.ts';

/** How often the page looks at the clock. One long timer would stand still while a phone sleeps. */
const LOOK_EVERY = 5_000;
const SAVING = 'Saving the email and its recipients… Please keep this page open.';

const countOf = (count: number, one: string) =>
  `${count.toLocaleString('en-US')} ${count === 1 ? one : `${one}s`}`;

interface Props {
  services: ConfirmServices;
  /** The address of the signed-in owner. */
  account: string;
  id: string;
}

/** Shows everything about a saved draft before it is sent, and confirms it. */
export function ReviewPage({ services, account, id }: Props) {
  const { outcome, retry } = useTask(useCallback(() => openReview(services, id), [services, id]));
  const { status } = outcome;
  const [result, setResult] = useState<NotConfirmed>();
  const isOpen = useIsOpen();
  const confirm = useAction(async (review: Review) => {
    setResult(undefined);
    const next = await confirmCampaign(services, review, account);
    if (next.status !== 'confirmed') setResult(next);
    // For good, so that the Back button does not return to a review of a confirmed campaign.
    else if (isOpen.current) window.location.replace(campaignAddress(id));
  });
  const isWaiting = status === 'loading' || confirm.busy;
  const refresh = () => {
    setResult(undefined);
    confirm.forgetError();
    retry();
  };
  if (status === 'done' && !outcome.value.review) {
    const { campaign } = outcome.value;
    return <ShownCampaign services={services} campaign={campaign} onCheck={refresh} />;
  }
  return (
    <>
      {/* It is always there, because screen readers only announce changes inside it. */}
      <div role="status">
        {status === 'loading' && (
          <p>Checking the campaign and its recipients… With many customers, this takes a while.</p>
        )}
        {confirm.busy && <p>{SAVING}</p>}
        {/* After a failure, another device may have confirmed the campaign. */}
        {status === 'done' && !confirm.busy && !result && confirm.error === undefined && (
          <p>Nothing has been sent. Please check everything on this page.</p>
        )}
      </div>
      {status === 'failed' && <ErrorMessage error={outcome.error} />}
      {status === 'done' && (
        <ShowReview
          review={outcome.value.review!}
          clock={services.clock}
          isConfirming={confirm.busy}
          onConfirm={(review) => void confirm.run(review)}
        />
      )}
      {result && <ConfirmOutcome result={result} id={id} />}
      {confirm.error !== undefined && <ErrorMessage error={confirm.error} />}
      {/* The same button before and after refreshing, so that it keeps the keyboard focus. */}
      <div className="buttons">
        <button
          type="button"
          aria-disabled={isWaiting}
          onClick={() => {
            if (!isWaiting) refresh();
          }}
        >
          {status === 'failed' ? 'Try again' : 'Refresh review'}
        </button>
      </div>
      <p>
        <a href={campaignAddress(id)}>Back to the campaign</a>
      </p>
    </>
  );
}

/** A time to check the review with. It changes when the review becomes too old. */
function useNow(review: Review, clock: Clock): Date {
  const [now, setNow] = useState(() => clock.now());
  const isOld = isReviewOld(review, now);
  // A layout effect, so that it already listens when the review appears.
  useLayoutEffect(() => {
    if (isOld) return;
    const look = () => {
      const current = clock.now();
      if (isReviewOld(review, current)) setNow(current);
    };
    const timer = setInterval(look, LOOK_EVERY);
    document.addEventListener('visibilitychange', look);
    // The review can have become too old since `now` was read.
    look();
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', look);
    };
  }, [review, clock, isOld]);
  return now;
}

interface ShowReviewProps {
  review: Review;
  clock: Clock;
  isConfirming: boolean;
  onConfirm: (review: Review) => void;
}

function ShowReview({ review, clock, isConfirming, onConfirm }: ShowReviewProps) {
  const now = useNow(review, clock);
  const check = useMemo(() => checkReview(review, now), [review, now]);
  const { draft, template, details, workedOut, sending } = review;
  const { recipients, skipped } = workedOut;
  const note = useId();
  return (
    <>
      <h2>{campaignName(draft)}</h2>
      {check.causes.length > 0 && <ReviewCauses causes={check.causes} review={review} />}
      <Warnings review={review} check={check} />

      <dl aria-label="Summary">
        <dt>Recipients</dt>
        <dd>{countOf(recipients.length, 'recipient')}</dd>
        <dt>Sending address</dt>
        <dd>{senderLine(details.name, sending)}</dd>
        <dt>Expected finish date</dt>
        <dd>
          <Finish review={review} />
        </dd>
      </dl>

      <section aria-label="Skipped customers">
        <h3>{skipped.length.toLocaleString('en-US')} skipped</h3>
        {byReason(skipped).map(({ label, customers }) => (
          <SkippedList key={label} label={label} customers={customers} />
        ))}
      </section>

      <section aria-label="Email to send">
        <h3>Email</h3>
        {template ? (
          <ReviewedEmail review={review} template={template} />
        ) : (
          <p>There is no email to show, because the campaign has no template.</p>
        )}
      </section>

      {check.isOld && (
        <p role="alert" className="error">
          This review is more than 15 minutes old, so it may be out of date. Press “Refresh review”
          before you confirm.
        </p>
      )}
      <p id={note}>
        After you confirm, the email and its recipients stay as they are now. You cannot change them
        any more.
      </p>
      <div className="buttons">
        <button
          type="button"
          // The review can become too old while this has the focus, so that only blocks it.
          disabled={check.causes.length > 0}
          aria-disabled={!check.mayConfirm || isConfirming}
          aria-describedby={note}
          onClick={() => {
            if (check.mayConfirm) onConfirm(review);
          }}
        >
          Confirm and send
        </button>
      </div>
      {/* On a phone, the message at the top is out of sight. Screen readers read only that one. */}
      {isConfirming && <p aria-hidden="true">{SAVING}</p>}
    </>
  );
}

/** What the owner should look at, although it does not block sending. */
function Warnings({ review, check }: { review: Review; check: ReviewCheck }) {
  const { causes, partsToReplace } = check;
  const { draft, sending, workedOut } = review;
  const missing = workedOut.missing.customerIds.length;
  const isResponding = sending.status !== 'not-responding';
  if (isResponding && partsToReplace.length === 0 && missing === 0) return null;
  return (
    <section aria-label="Warnings" className="warning">
      <p>
        {causes.length > 0
          ? 'Please check this too:'
          : 'Please check this first. It does not stop you from sending:'}
      </p>
      {!isResponding && (
        <p>
          {sending.reason} {sending.nextStep} <a href="#/settings">Sending account in Settings</a>
        </p>
      )}
      {partsToReplace.length > 0 && (
        <>
          <p>The email still has parts in square brackets, and customers would read them:</p>
          <ul aria-label="Parts to replace">
            {partsToReplace.map((part) => (
              <li key={part}>{part}</li>
            ))}
          </ul>
          <p>
            <a href={`#/templates/${draft.templateId}`}>Replace them in the template</a>
          </p>
        </>
      )}
      <MissingCustomers count={missing} />
    </section>
  );
}

function Finish({ review: { finish, dailyLimit, waitingFirst } }: { review: Review }) {
  if (!finish) return 'None, because there are no recipients';
  return (
    <>
      <p>{finish.toLocaleDateString('en-US', { dateStyle: 'full' })}</p>
      <p>
        This is an estimate for sending from today, with at most {countOf(dailyLimit, 'email')} per
        day.
        {waitingFirst > 0 &&
          ` It includes ${countOf(waitingFirst, 'email')} of other campaigns that ${waitingFirst === 1 ? 'is' : 'are'} still waiting.`}
      </p>
    </>
  );
}

/** Uses only what the review holds, so that the owner sees what will be saved. */
function ReviewedEmail({ review, template }: { review: Review; template: TemplateWithPictures }) {
  const { details, siteAddress, sending, workedOut } = review;
  const [width, setWidth] = useState(PHONE_WIDTH);
  const recipient = workedOut.recipients[0];
  const { email } = useMemo(
    () =>
      previewEmail({
        template: template.template,
        pictures: template.pictures,
        customer: recipient ?? EXAMPLE_CUSTOMER,
        details,
        siteAddress,
      }),
    [template, recipient, details, siteAddress],
  );
  return (
    <>
      <p>Template: {template.template.name}</p>
      <p>
        {recipient
          ? `Shown for ${nameAndAddress(recipient)}`
          : 'There are no recipients, so this is the made-up customer Ana Example.'}
      </p>
      <WidthChoice width={width} onChange={setWidth} />
      <ShownEmail email={email} from={senderLine(email.senderName, sending)} width={width} />
    </>
  );
}

/** A button that opens the names. It shows only some of them at a time, for slow phones. */
function SkippedList({ label, customers }: { label: string; customers: Customer[] }) {
  const [isOpen, setIsOpen] = useState(false);
  const [limit, setLimit] = useState(PAGE_SIZE);
  const list = useRef<HTMLUListElement>(null);
  const showMore = () => {
    flushSync(() => setLimit(limit + PAGE_SIZE));
    // The pressed button moves down or disappears, so continue at the first new name.
    (list.current!.children[limit] as HTMLElement).focus();
  };
  return (
    <div>
      <button type="button" aria-expanded={isOpen} onClick={() => setIsOpen(!isOpen)}>
        {label}: {customers.length.toLocaleString('en-US')}
      </button>
      {isOpen && (
        <>
          <ul ref={list} className="list" aria-label={label}>
            {customers.slice(0, limit).map((customer) => (
              <li key={customer.id} tabIndex={-1}>
                {nameAndAddress(customer)}
              </li>
            ))}
          </ul>
          {customers.length > limit && (
            <button type="button" onClick={showMore}>
              Show more
            </button>
          )}
        </>
      )}
    </div>
  );
}
