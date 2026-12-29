/**
 * Everything that the cloud job may write in Google's log about a problem. The log must never
 * contain customer details or the access token, so it only gets these fixed texts.
 */
const MESSAGES = {
  'no-project-id': 'The script property PROJECT_ID is missing.',
  'invalid-project-id': 'The script property PROJECT_ID is not a Firebase project ID.',
  'no-site-url': 'The script property SITE_URL is missing.',
  'invalid-site-url':
    'The script property SITE_URL must be the real web address, such as https://shop.example.com.',
  'free-limit': 'Firestore refused the request, because a limit is reached. A later run continues.',
  'no-permission': 'This account has no access to the database.',
  'refused-request': 'Firestore did not accept the request.',
  'no-answer': 'Firestore did not answer properly. A later run tries again.',
  'damaged-answer': 'The answer of Firestore could not be understood.',
  'damaged-record':
    'A record of a customer is damaged. She gets no email until somebody repairs it.',
  'maybe-saved': 'The answer to a save was lost. The change may be saved or not.',
  'no-own-address':
    'This copy of the job could not read the address of its Gmail account, so it sends nothing.',
  'no-email-count': 'Gmail did not tell how many emails are left today.',
  'damaged-limit':
    'The saved daily limit is damaged, so nothing is sent. Save the limit again in the settings.',
  'lost-places':
    'The count of the last 24 hours was missing or damaged. Sending continues after 24 hours.',
  'places-not-saved':
    'Another copy of the job counted emails all the time, so none was started. A later run continues.',
  'result-not-saved':
    'A result could not be saved, because its records changed all the time. A later run continues.',
  'damaged-campaign': 'A running campaign is damaged, so nothing is sent for it.',
  'damaged-pictures':
    'A picture of a running campaign is missing or damaged. Its emails keep waiting.',
} as const;

export type JobProblem = keyof typeof MESSAGES;

export class JobError extends Error {
  readonly problem: JobProblem;

  constructor(problem: JobProblem) {
    super(MESSAGES[problem]);
    this.problem = problem;
  }
}

/** The only text about an error that may be logged or thrown out of the job. */
export const safeMessage = (error: unknown): string =>
  error instanceof JobError
    ? MESSAGES[error.problem]
    : 'The job stopped because of an unexpected problem.';
