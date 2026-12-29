import { useLayoutEffect, useRef, useState } from 'react';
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

interface Props {
  services: RecipientServices;
  audience: Audience;
  /** True while the audience is about to change. */
  isWaiting: boolean;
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

interface Count {
  busy?: boolean;
  result?: WorkedOut;
  error?: unknown;
}

/**
 * Shows how many customers receive the campaign. Only when she asks, because it reads every chosen
 * customer. Another audience removes the number, and a late answer for the earlier one is ignored.
 */
export function CountRecipients({ services, audience, isWaiting, onMissingGroups }: Props) {
  const [{ busy = false, result, error }, setCount] = useState<Count>({});
  /** The count whose answer matters. */
  const activeCount = useRef<symbol>(undefined);
  const canCount = hasRecipients(audience) && !isWaiting;

  // Not a `key` on this component, because the button would then lose the keyboard focus. A layout
  // effect, so that the old number is never on the screen together with the new choice.
  const choice = JSON.stringify(audience);
  useLayoutEffect(
    () => () => {
      activeCount.current = undefined;
      setCount({});
    },
    [choice],
  );

  const run = async () => {
    if (activeCount.current) return;
    const thisCount = Symbol('count');
    activeCount.current = thisCount;
    setCount({ busy: true });
    const finish = (count: Count) => {
      if (activeCount.current !== thisCount) return;
      activeCount.current = undefined;
      setCount(count);
      if (count.result) onMissingGroups(count.result.missing.groupIds);
    };
    await workOutRecipients(services, audience).then(
      (workedOut) => finish({ result: workedOut }),
      (failure: unknown) => finish({ error: failure }),
    );
  };
  return (
    <section aria-label="Number of recipients">
      <button
        type="button"
        aria-disabled={busy || !canCount}
        onClick={() => {
          if (canCount) void run();
        }}
      >
        Count recipients
      </button>
      {/* It is always there, because screen readers only announce changes inside it. */}
      <div role="status">
        {busy && <p>Counting…</p>}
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
