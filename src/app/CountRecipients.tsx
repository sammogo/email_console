import { useState } from 'react';
import { hasRecipients } from '../modules/campaigns/drafts.ts';
import {
  workOutRecipients,
  type Audience,
  type RecipientServices,
  type SkipReason,
  type WorkedOut,
} from '../modules/campaigns/recipients.ts';
import { customerCount } from './customer-pages.ts';
import { ErrorMessage } from './parts.tsx';
import { useAction } from './use-action.ts';

interface Props {
  services: RecipientServices;
  audience: Audience;
  /** Receives the chosen and excluded groups that turned out to be deleted. */
  onMissingGroups: (groupIds: string[]) => void;
}

const REASONS: Record<SkipReason, string> = {
  unsubscribed: 'Unsubscribed',
  bounced: 'Bounced',
  'excluded-group': 'In a group that you left out',
  'invalid-address': 'The email address is not valid',
  'damaged-entry': 'The do-not-send entry is damaged',
};

/**
 * Shows how many customers receive the campaign. Only when she asks, because it reads every chosen
 * customer. Use another `key` for another audience, so that an old number or a late answer is gone.
 */
export function CountRecipients({ services, audience, onMissingGroups }: Props) {
  const [result, setResult] = useState<WorkedOut>();
  const isChosen = hasRecipients(audience);
  const { run, busy, error } = useAction(async () => {
    if (!isChosen) return;
    setResult(undefined);
    const workedOut = await workOutRecipients(services, audience);
    setResult(workedOut);
    onMissingGroups(workedOut.missing.groupIds);
  });
  return (
    <section aria-label="Number of recipients">
      <button type="button" aria-disabled={busy || !isChosen} onClick={() => void run()}>
        Count recipients
      </button>
      {/* It is always there, because screen readers only announce changes inside it. */}
      <div role="status">
        {busy && isChosen && <p>Counting…</p>}
        {result && <Numbers {...result} />}
      </div>
      {error !== undefined && <ErrorMessage error={error} />}
    </section>
  );
}

function Numbers({ recipients, skipped, missing }: WorkedOut) {
  const reasons = Object.entries(REASONS)
    .map(([reason, label]) => ({
      label,
      count: skipped.filter((one) => one.reason === reason).length,
    }))
    .filter(({ count }) => count > 0);
  const gone = missing.customerIds.length;
  return (
    <>
      <p>
        <strong>
          {recipients.length.toLocaleString('en-US')}{' '}
          {recipients.length === 1 ? 'recipient' : 'recipients'}
        </strong>
        {`, ${skipped.length.toLocaleString('en-US')} skipped`}
      </p>
      {reasons.length > 0 && (
        <ul aria-label="Skipped">
          {reasons.map(({ label, count }) => (
            <li key={label}>
              {label}: {count.toLocaleString('en-US')}
            </li>
          ))}
        </ul>
      )}
      {gone > 0 && (
        <p>
          {customerCount(gone)} that you selected {gone === 1 ? 'was' : 'were'} deleted or got
          another email address, and will not receive this campaign. To include somebody with a new
          address, select her again.
        </p>
      )}
    </>
  );
}
