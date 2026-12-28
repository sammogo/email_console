import { useState } from 'react';
import {
  checkRecipient,
  markBounced,
  undoBounced,
  unsubscribe,
  type BlockReason,
  type Entry,
  type SuppressionServices,
} from '../modules/suppression/do-not-send.ts';
import { ConfirmDialog } from './ConfirmDialog.tsx';
import { ErrorMessage } from './parts.tsx';
import { useAction } from './use-action.ts';

interface Props {
  services: SuppressionServices;
  customer: { id: string; email: string };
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
  bounce: { label: 'Mark as bounced', note: 'You can undo this later.', change: markBounced },
  unsubscribe: { label: 'Unsubscribe', note: 'This cannot be undone.', change: unsubscribe },
};

/** Shows why a customer receives no campaigns, and lets the owner block her. */
export function DoNotSend({ services, customer: { id, email }, loaded }: Props) {
  const [entry, setEntry] = useState(loaded);
  const [asking, setAsking] = useState<keyof typeof QUESTIONS>();
  const undo = useAction(async () => setEntry(await undoBounced(services, id)));

  const { mayReceive, reasons } = checkRecipient(email, entry);
  const { unsubscribedAt, bouncedAt } = !entry || entry === 'damaged' ? {} : entry;
  const dates: Partial<Record<BlockReason, Date>> = {
    unsubscribed: unsubscribedAt,
    bounced: bouncedAt,
  };
  const question = asking && QUESTIONS[asking];
  return (
    <>
      <div role="status">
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
            onClick={() => (bouncedAt ? void undo.run() : setAsking('bounce'))}
          >
            {bouncedAt ? 'Undo bounced' : QUESTIONS.bounce.label}
          </button>
          {!unsubscribedAt && (
            <button type="button" onClick={() => setAsking('unsubscribe')}>
              {QUESTIONS.unsubscribe.label}
            </button>
          )}
        </div>
      )}
      {undo.error !== undefined && <ErrorMessage error={undo.error} />}
      {question && (
        <ConfirmDialog
          title={`${question.label}?`}
          confirmLabel={question.label}
          action={async () => setEntry(await question.change(services, id))}
          onClose={() => setAsking(undefined)}
        >
          {email} will not receive any campaigns. {question.note}
        </ConfirmDialog>
      )}
    </>
  );
}
