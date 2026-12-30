/**
 * Why somebody did not get her email, or perhaps did not. The code is saved in the field `reason` of
 * the recipient, together with her status. It never contains a text of Google or customer details.
 * Codes that are saved in old campaigns must keep their meaning.
 */
export interface OutcomeReasons {
  skipped:
    | 'unsubscribed'
    | 'bounced'
    /** She was deleted or has another address, even if somebody else has the old one by now. */
    | 'customer-gone'
    /** The owner deleted her, and her name and address were erased here too. */
    | 'customer-deleted';
  failed:
    | 'cannot-be-built'
    | 'refused-by-gmail'
    /** Gmail had a temporary problem every time. */
    | 'tried-3-times';
  uncertain:
    /** The run ended after it saved "sending", and nobody knows whether Gmail got the email. */
    | 'run-stopped'
    /** Gmail answered with something that means neither "sent" nor "not sent". */
    | 'unknown-answer';
}

export type SkippedReason = OutcomeReasons['skipped'];
