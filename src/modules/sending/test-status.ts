/** What can become of a test email. The panel and the cloud job both use this. */
import type { OutcomeReasons } from './outcome-reason.ts';

/** Why a test was not sent. The code is saved in the field `reason`. */
export type TestFailure =
  | OutcomeReasons['failed']
  /** The address may not use the panel any more, or that could not be read. */
  | 'not-approved'
  | 'damaged-pictures';

/** What the owner sees. "Waiting" also means that it is being sent at this moment. */
export type TestStatus =
  /** Delayed means that the daily limit is reached. */
  | { status: 'waiting'; isDelayed: boolean }
  | { status: 'sent' | 'uncertain' }
  /** The reason is missing when the job is newer than this page. */
  | { status: 'failed'; reason: TestFailure | undefined };

const FAILURES: unknown[] = [
  'cannot-be-built',
  'refused-by-gmail',
  'tried-3-times',
  'not-approved',
  'damaged-pictures',
] satisfies TestFailure[];

/** Whether the test has no final status yet. */
export const isOpenTest = (status: unknown): boolean =>
  status === 'waiting' || status === 'sending';

/** Reads the fields of a saved test. */
export function readTestStatus(data: Record<string, unknown>): TestStatus {
  const { status, reason, isDelayed } = data;
  if (isOpenTest(status)) return { status: 'waiting', isDelayed: isDelayed === true };
  if (status === 'sent') return { status };
  if (status !== 'failed') return { status: 'uncertain' };
  return { status, reason: FAILURES.includes(reason) ? (reason as TestFailure) : undefined };
}
