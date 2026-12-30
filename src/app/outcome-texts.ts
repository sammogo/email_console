import type { ResultStatus } from '../modules/campaigns/campaigns.ts';
import type { Ending } from '../modules/campaigns/progress.ts';
import type { OutcomeReasons } from '../modules/sending/outcome-reason.ts';

const REASONS: { [Status in ResultStatus]: Record<OutcomeReasons[Status], string> } = {
  skipped: {
    unsubscribed: 'Unsubscribed before this email was sent.',
    bounced: 'The address is marked as bounced, so emails do not reach it.',
    'customer-gone':
      'Deleted from your customers, or got another address, after you confirmed the campaign.',
    'customer-deleted': 'Customer deleted before this email was sent.',
  },
  failed: {
    'cannot-be-built':
      'The email could not be made, because the saved details of this customer are not complete or not valid.',
    'refused-by-gmail':
      'Gmail refused the email, for example because it does not accept the address.',
    'tried-3-times': 'Gmail had a temporary problem each of the 3 times that this was tried.',
  },
  uncertain: {
    'run-stopped': 'Sending was interrupted before the result could be saved.',
    'unknown-answer': 'Gmail did not clearly say whether the email was sent.',
  },
};

/** Recipients of older campaigns have no reason, and a code can be newer than this page. */
export const reasonText = (status: ResultStatus, reason: string | undefined): string =>
  new Map<string | undefined, string>(Object.entries(REASONS[status])).get(reason) ??
  'The reason was not saved, or this page does not know it.';

/** What each of these results means. */
export const RESULT_TEXTS: Record<ResultStatus, string> = {
  failed: 'These customers did not get the email. It will not be sent again automatically.',
  uncertain:
    'It is not certain whether these customers got the email. It may have arrived, and it will not be sent again automatically. If it is important, contact them yourself.',
  skipped: 'These customers were left out on purpose, so they did not get the email.',
};

export const ENDINGS: Record<Ending, string> = {
  'all-sent': 'All emails were sent.',
  'some-skipped': 'All emails were sent, except to the customers who were skipped.',
  'with-problems':
    'Finished, but not every email was certainly sent. A failed email was not sent, and an uncertain one may have arrived. Open the numbers below to see which customers and why.',
  'none-sent': 'Finished, but no email was sent. Open the numbers below to see why.',
  'none-certain':
    'Finished, but it is not certain that any email was sent. Open the numbers below to see why.',
};
