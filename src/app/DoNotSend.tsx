import { useEffect, useRef, useState } from 'react';
import type { Customer, CustomerStore } from '../modules/contacts/customers.ts';
import {
  checkRecipient,
  markBounced,
  undoBounced,
  unsubscribe,
  type BlockReason,
  type Entry,
  type SuppressionServices,
} from '../modules/suppression/do-not-send.ts';
import { ChangedElsewhere } from './ChangedElsewhere.tsx';
import { ConfirmDialog } from './ConfirmDialog.tsx';
import { ErrorMessage } from './parts.tsx';
import { useAction } from './use-action.ts';

interface Props {
  services: SuppressionServices & { customers: CustomerStore };
  customer: Customer;
  /** The entry as it was when the page opened. */
  loaded: Entry;
}

const LABELS: Record<BlockReason, string> = {
  unsubscribed: 'Unsubscribed',
  bounced: 'Bounced',
  'invalid-address': 'The email address is not valid',
  'damaged-entry': 'The do-not-send entry is damaged',
};
const QUESTIONS = {
  bounce: {
    label: 'Mark as bounced',
    note: 'You can undo this later.',
    change: (services: SuppressionServices, { id }: Customer) => markBounced(services, id),
  },
  unsubscribe: { label: 'Unsubscribe', note: 'This cannot be undone.', change: unsubscribe },
};

/** Shows why a customer receives no campaigns, and lets the owner block her. */
export function DoNotSend({ services, customer, loaded }: Props) {
  const { id, email, linkCode } = customer;
  const [entry, setEntry] = useState(loaded);
  const [asking, setAsking] = useState<keyof typeof QUESTIONS>();
  /** Set when this page turns out to be out of date. */
  const [changed, setChanged] = useState<{ current: Customer | undefined }>();
  // After an answered question, the failure of an earlier undo is old news. It can have come before
  // the answer, or still come after it.
  const answers = useRef(0);
  const undo = useAction(async () => {
    const answersBefore = answers.current;
    setChanged(undefined);
    try {
      setEntry(await undoBounced(services, id));
    } catch (error) {
      if (answers.current === answersBefore) throw error;
    }
  });
  const ask = (name: keyof typeof QUESTIONS) => {
    setChanged(undefined);
    setAsking(name);
  };
  const answer = async (name: keyof typeof QUESTIONS) => {
    const saved = await QUESTIONS[name].change(services, customer);
    if (saved === 'changed-elsewhere') {
      setChanged({ current: await services.customers.withLinkCode(linkCode) });
    } else setEntry(saved);
    answers.current += 1;
    undo.forgetError();
  };

  const status = useRef<HTMLDivElement>(null);
  const asked = useRef(false);
  useEffect(() => {
    // The browser returns the focus to the button that opened the dialog. When that button is gone,
    // nothing has the focus, so move it to the text that replaced the button.
    if (asked.current && !asking && document.activeElement === document.body) {
      status.current?.focus();
    }
    asked.current = asking !== undefined;
  }, [asking]);

  const { mayReceive, reasons } = checkRecipient(email, entry);
  const { unsubscribedAt, bouncedAt } = !entry || entry === 'damaged' ? {} : entry;
  const dates: Partial<Record<BlockReason, Date>> = {
    unsubscribed: unsubscribedAt,
    bounced: bouncedAt,
  };
  const question = asking && QUESTIONS[asking];
  return (
    <>
      <div role="status" ref={status} tabIndex={-1}>
        {reasons.map((reason) => (
          <p key={reason}>
            <strong>{LABELS[reason]}</strong>
            {dates[reason] &&
              ` on ${dates[reason].toLocaleDateString('en-US', { dateStyle: 'long' })}`}
          </p>
        ))}
        {!mayReceive && <p>This address does not receive campaigns.</p>}
      </div>
      {entry !== 'damaged' && (
        <div className="buttons">
          {/* One button with two names, so that it keeps the keyboard focus. */}
          <button
            type="button"
            aria-disabled={undo.busy}
            onClick={() => (bouncedAt ? void undo.run() : ask('bounce'))}
          >
            {bouncedAt ? 'Undo bounced' : QUESTIONS.bounce.label}
          </button>
          {!unsubscribedAt && (
            <button type="button" onClick={() => ask('unsubscribe')}>
              {QUESTIONS.unsubscribe.label}
            </button>
          )}
        </div>
      )}
      {undo.error !== undefined && <ErrorMessage error={undo.error} />}
      {changed && <ChangedElsewhere current={changed.current} />}
      {question && (
        <ConfirmDialog
          title={`${question.label}?`}
          confirmLabel={question.label}
          action={() => answer(asking)}
          onClose={() => setAsking(undefined)}
        >
          {email} will not receive any campaigns. {question.note}
        </ConfirmDialog>
      )}
    </>
  );
}
