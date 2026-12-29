/**
 * The test emails of the cloud job. A test goes only to an account that may use the panel, so a
 * damaged record can never send it to a customer.
 */
import { cleanAddress } from '../suppression/address.ts';
import { TEST_CODE } from '../suppression/link-code.ts';
import type { EmailParts } from './build-email.ts';
import { NOBODY } from './erased.ts';
import { hasEmail, hasTexts, type FrozenEmail, type HeldRecord } from './job-campaign.ts';
import type { Fields, JobDatabase, StoredRecord } from './job-database.ts';
import { JobError } from './job-problem.ts';
import { CHOICE, isChosen, type OwnAccount } from './own-account.ts';
import { SAVE_TRIES, type Outcome } from './save-outcome.ts';
import { isOpenTest, type TestFailure } from './test-status.ts';

export const TEST_EMAILS = 'testEmails';
const MAX_TESTS = 20;
/** Pictures have these numbers. */
const NUMBERS = [1, 2, 3];
const FINAL: unknown[] = ['sent', 'failed', 'uncertain'];
/** Nobody knows whether Gmail has the email. */
export const STOPPED = { status: 'uncertain', reason: 'run-stopped' } as const;

export interface JobTestEmail extends FrozenEmail {
  /** The owner's address with the name of the previewed customer, and the code of nobody. */
  customer: EmailParts['customer'];
  attempts: number;
}

export type TestOutcome =
  Exclude<Outcome, { status: 'skipped' | 'failed' }> | { status: 'failed'; reason: TestFailure };

/** Returns nothing when the test is damaged. */
export function readTestEmail({ data }: StoredRecord): JobTestEmail | undefined {
  const { attempts, neutralGreeting } = data;
  if (!hasEmail(data) || !hasTexts(data, ['to', 'firstName', 'lastName'])) return undefined;
  const { to, firstName, lastName } = data as object as Record<string, string>;
  // A slash would lead to another record than the one of an approved account.
  if (!Number.isSafeInteger(attempts) || to!.includes('/')) return undefined;
  const { template, details, pictureCount } = data;
  const customer = {
    ...{ email: cleanAddress(to!), firstName: firstName!, lastName: lastName! },
    ...(neutralGreeting === true && { neutralGreeting: true as const }),
    linkCode: TEST_CODE,
  };
  return { template, details, pictureCount, customer, attempts: attempts as number };
}

/** The record that exists for every address that may use the panel, as in the security rules. */
export const approvalOf = (address: string): string => `allowedUsers/${address}`;

/**
 * The last check before a test, in one call. It needs no check of the do-not-send list, because the
 * owner asked for this email herself.
 */
export function checkBeforeTest(
  { database, account }: { database: JobDatabase; account: OwnAccount | undefined },
  address: string,
): 'may-receive' | 'not-approved' | 'not-chosen' {
  try {
    const [approval, choice] = database.read([approvalOf(address), CHOICE]);
    if (!isChosen(choice, account)) return 'not-chosen';
    return approval ? 'may-receive' : 'not-approved';
  } catch (error) {
    // It would stay unclear in every run, so the test must not wait for ever.
    if (error instanceof JobError && error.problem === 'damaged-record') return 'not-approved';
    throw error;
  }
}

/**
 * All tests that still need the job: those without a final status, and those whose pictures must be
 * deleted. One search for everything keeps an empty run cheap.
 */
export const findTests = (database: JobDatabase): StoredRecord[] =>
  database.find({ collection: TEST_EMAILS, field: 'needsJob', is: true, limit: MAX_TESTS });

/**
 * Saves what became of a test, exactly once. `test` is the record as this run read or saved it. When
 * it was changed since then, this is already saved or another run decided. With a final status, the
 * test needs the job only for its pictures, so that a crash cannot leave them for ever. Nobody needs
 * the previewed customer after that. She may even be deleted already, while her preview was open.
 */
export function saveTestOutcome(
  database: JobDatabase,
  test: HeldRecord & Pick<StoredRecord, 'data'>,
  outcome: TestOutcome,
  isDelayed = false,
): void {
  const { path, updateTime } = test;
  const data: Fields = {
    ...outcome,
    ...(isDelayed && { isDelayed }),
    ...(outcome.status !== 'waiting' && {
      needsJob: test.data['pictureCount'] !== 0,
      ...NOBODY,
    }),
  };
  let problem: unknown;
  for (let tries = 0; tries < SAVE_TRIES; tries++) {
    try {
      if (tries > 0 && database.read([path])[0]?.updateTime !== updateTime) return;
      if (database.save([{ path, updateTime, data }]).status === 'saved') return;
      problem = new JobError('result-not-saved');
    } catch (error) {
      problem = error;
    }
  }
  throw problem;
}

/** Tells the owner that her test waits for the daily limit. This is saved only once. */
export function saveDelay(database: JobDatabase, { path, updateTime, data }: StoredRecord): void {
  // When this is refused, another copy of the job is working on the test.
  if (data['isDelayed'] !== true) database.save([{ path, updateTime, data: { isDelayed: true } }]);
}

/**
 * Deletes the pictures of a test that has its final status. In one step, so that they count as
 * deleted only when they are. A test whose status cannot be read is never sent, and ends here too.
 */
export function endTest(database: JobDatabase, { path, updateTime, data }: StoredRecord): void {
  if (isOpenTest(data['status'])) return;
  const isFinal = FINAL.includes(data['status']);
  const change = { needsJob: false, ...(!isFinal && { ...STOPPED, ...NOBODY }) };
  const pictures = NUMBERS.map((number) => `${path}/pictures/${number}`);
  // When this is refused, another copy of the job did the same.
  database.save([{ path, updateTime, data: change }], pictures);
}
