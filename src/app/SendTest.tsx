import { useEffect, useState, type ReactNode } from 'react';
import type { EmailProblem } from '../modules/sending/build-email.ts';
import {
  canWaitFor,
  requestTest,
  type RequestTestResult,
  type TestEmailServices,
  type TestRequest,
} from '../modules/sending/test-email.ts';
import type { TestFailure, TestStatus } from '../modules/sending/test-status.ts';
import { ErrorMessage } from './parts.tsx';
import { explain } from './TemplateProblems.tsx';
import { useAction } from './use-action.ts';

const FAILURES: Record<TestFailure, string> = {
  'cannot-be-built': 'The saved test is damaged. Please send a new one.',
  'refused-by-gmail': 'Gmail refused it. The email may be too long.',
  'tried-3-times': 'Gmail had a problem 3 times. Please try again later.',
  'not-approved': 'The cloud job could not confirm that this account may use the Email Console.',
  'damaged-pictures': 'A picture of the test is missing or damaged. Please send a new one.',
};

interface Props extends TestRequest {
  services: TestEmailServices;
  /** Says in plain words what is wrong with the email. */
  explainEmail: (problem: EmailProblem) => ReactNode;
}

/** Sends the shown email to the owner herself. She cannot enter another address. */
export function SendTest({ services, explainEmail, ...request }: Props) {
  /** Each press has a new number, because it can lead to the same test again. */
  const [pressed, setPressed] = useState<{ number: number; result?: RequestTestResult }>({
    number: 0,
  });
  const { run, busy, error } = useAction(async () => {
    const { number } = pressed;
    setPressed({ number });
    setPressed({ number: number + 1, result: await requestTest(services, request) });
  });
  const { result } = pressed;
  return (
    <section aria-label="Test email">
      <button type="button" aria-disabled={busy} onClick={() => void run()}>
        Send me a test
      </button>
      <p>A test goes only to {request.account}.</p>
      {/* It is always there, because screen readers only announce changes inside it. */}
      <div role="status">
        {busy && <p>Asking for the test…</p>}
        {result?.status === 'requested' && (
          <Requested
            key={pressed.number}
            store={services.testEmails}
            result={result}
            account={request.account}
          />
        )}
      </div>
      {result?.status === 'refused' && <Refused result={result} explainEmail={explainEmail} />}
      {error !== undefined && <ErrorMessage error={error} />}
    </section>
  );
}

interface RequestedProps {
  store: TestEmailServices['testEmails'];
  result: Extract<RequestTestResult, { status: 'requested' }>;
  account: string;
}

/** Follows the test while the preview is open. */
function Requested({ store, result: { id, sending }, account }: RequestedProps) {
  const [current, setCurrent] = useState<TestStatus>({ status: 'waiting', isDelayed: false });
  const [error, setError] = useState<unknown>();
  useEffect(() => store.watch(id, setCurrent, setError), [store, id]);
  if (error !== undefined) return <ErrorMessage error={error} />;
  return (
    <>
      <p>
        <strong>{NAMES[current.status]}</strong>
      </p>
      <Meaning current={current} account={account} />
      {current.status === 'waiting' && sending.status !== 'ready' && (
        <p>
          {sending.reason} {sending.nextStep}
        </p>
      )}
    </>
  );
}

const NAMES: Record<TestStatus['status'], string> = {
  waiting: 'Waiting',
  sent: 'Sent',
  failed: 'Failed',
  uncertain: 'Uncertain',
};

function Meaning({ current, account }: { current: TestStatus; account: string }) {
  switch (current.status) {
    case 'waiting':
      return current.isDelayed ? (
        <p>
          The test goes to {account}. The daily limit is reached, so it arrives when sending
          continues.
        </p>
      ) : (
        <p>The test goes to {account}. It arrives in about 10 minutes.</p>
      );
    case 'sent':
      return (
        <p>The test was sent to {account}. If you do not see it, look in the spam folder too.</p>
      );
    case 'failed':
      return <p>The test was not sent. {current.reason && FAILURES[current.reason]}</p>;
    case 'uncertain':
      return (
        <p>
          The test to {account} may have arrived, and it is not sent again. Look in your inbox
          before you send a new one.
        </p>
      );
  }
}

interface RefusedProps extends Pick<Props, 'explainEmail'> {
  result: Extract<RequestTestResult, { status: 'refused' }>;
}

function Refused({ result, explainEmail }: RefusedProps) {
  const { templateProblems, emailProblems, sending } = result;
  return (
    <div role="alert" className="error">
      <p>No test was sent. Please correct this first:</p>
      <ul aria-label="Why no test was sent">
        {templateProblems.map(explain).map((sentence) => (
          <li key={sentence}>{sentence}</li>
        ))}
        {emailProblems.map((problem) => (
          <li key={JSON.stringify(problem)}>{explainEmail(problem)}</li>
        ))}
        {sending.status !== 'ready' && !canWaitFor(sending) && (
          <li>
            {sending.reason} {sending.nextStep} <a href="#/settings">Sending account in Settings</a>
          </li>
        )}
      </ul>
    </div>
  );
}
