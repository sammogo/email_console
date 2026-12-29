import { useCallback, useState } from 'react';
import {
  daysToSend,
  DEFAULT_LIMIT,
  HIGHEST_LIMIT,
  isDailyLimit,
  readTyped,
  saveDailyLimit,
  type DailyLimitServices,
  type SaveLimitResult,
} from '../modules/sending/daily-limit.ts';
import { ErrorMessage } from './parts.tsx';
import { useAction } from './use-action.ts';
import { useTask } from './use-task.ts';
import { Waiting } from './Waiting.tsx';

const EXAMPLE_EMAILS = 1000;

/** Shows how many emails are sent per day, and lets the owner change it. */
export function DailyLimit({ services }: { services: DailyLimitServices }) {
  const { dailyLimit } = services;
  const { outcome, retry } = useTask(useCallback(() => dailyLimit.get(), [dailyLimit]));
  return (
    <section aria-label="Daily limit">
      <h2>Daily limit</h2>
      {outcome.status === 'done' ? (
        <EditLimit services={services} loaded={outcome.value} />
      ) : (
        <Waiting outcome={outcome} retry={retry} />
      )}
    </section>
  );
}

function EditLimit({ services, loaded }: { services: DailyLimitServices; loaded: number }) {
  const [saved, setSaved] = useState(loaded);
  const [typed, setTyped] = useState(String(loaded));
  const [result, setResult] = useState<SaveLimitResult['status']>();
  const { run, busy, error } = useAction(async () => {
    setResult(undefined);
    const outcome = await saveDailyLimit(services, typed);
    setResult(outcome.status);
    if (outcome.status !== 'saved') return;
    setSaved(outcome.limit);
    setTyped(String(outcome.limit));
  });
  const number = readTyped(typed);
  const limit = isDailyLimit(number) ? number : saved;

  return (
    <>
      <p>
        This is the most that all sending accounts together send in 24 hours. A larger campaign
        continues by itself the next day. A change also applies to a campaign that is already being
        sent.
      </p>
      <form
        autoComplete="off"
        onSubmit={(event) => {
          event.preventDefault();
          void run();
        }}
      >
        <label className="field">
          Emails per day
          <input
            // A number field would hide from the app what was typed when it is not a number.
            type="text"
            inputMode="numeric"
            value={typed}
            // What is typed while saving would be lost afterwards.
            readOnly={busy}
            onChange={(event) => {
              setTyped(event.target.value);
              // The new number is not saved yet.
              setResult(undefined);
            }}
          />
        </label>
        {number !== undefined && number > DEFAULT_LIMIT && (
          <p role="status">
            Google documents only {DEFAULT_LIMIT} emails a day for free Gmail accounts. With a
            higher limit, Google may stop sending earlier.
          </p>
        )}
        <p>
          Example: with {limit} emails per day, a campaign with{' '}
          {EXAMPLE_EMAILS.toLocaleString('en-US')} emails takes{' '}
          {daysToSend(EXAMPLE_EMAILS, limit).toLocaleString('en-US')} days when nothing else is
          being sent.
        </p>
        <button type="submit" aria-disabled={busy}>
          Save limit
        </button>
        {error !== undefined && <ErrorMessage error={error} />}
        {result === 'saved' && <p role="status">The daily limit was saved.</p>}
        {result === 'invalid' && (
          <p role="alert" className="error">
            Please type a whole number from 1 to {HIGHEST_LIMIT}, using only the digits 0 to 9.
          </p>
        )}
      </form>
    </>
  );
}
