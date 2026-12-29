/**
 * Decides what became of one email. A wrong "not sent" sends a second email later, so everything
 * that is not certain is "uncertain".
 */
import {
  DailyLimitError,
  FailedSendError,
  TemporarySendError,
  type EmailMessage,
  type EmailSender,
} from './email-sender.ts';

export type SendResult = 'sent' | 'limit-reached' | 'temporary' | 'failed' | 'uncertain';

/** Hands one email to the service. It never throws, and it never tries again. */
export function handOver(sender: Pick<EmailSender, 'send'>, message: EmailMessage): SendResult {
  try {
    sender.send(message);
    return 'sent';
  } catch (error) {
    if (error instanceof DailyLimitError) return 'limit-reached';
    if (error instanceof TemporarySendError) return 'temporary';
    if (error instanceof FailedSendError) return 'failed';
    return 'uncertain';
  }
}

/**
 * The only messages of `MailApp.sendEmail` that mean "not sent": Google refused the call before it
 * accepted the email. Add a message only when that is certain. Google translates its messages for
 * accounts in other languages, and those are uncertain too.
 */
const DAILY_LIMIT = /^(?:Exception: )?Service invoked too many times(?: for one day)?: email\.?$/i;
const TOO_FAST = /^(?:Exception: )?Service invoked too many times in a short time: email\b/i;
const REFUSED =
  /^(?:Exception: )?(?:Invalid email: |Failed to send email: no recipient|Limit exceeded: Email (?:Body Size|Total Attachments Size|Attachments Per Message)\b)/i;

/**
 * Turns an error of `MailApp.sendEmail` into one that handOver() understands. The result never
 * repeats Google's text, because that can contain the address.
 */
export function readMailError(error: unknown): Error {
  const text = String((error as { message?: unknown } | null | undefined)?.message);
  if (DAILY_LIMIT.test(text)) return new DailyLimitError('Gmail sends no more emails today.');
  if (TOO_FAST.test(text)) return new TemporarySendError('Gmail was asked too often.');
  if (REFUSED.test(text)) return new FailedSendError('Gmail refused the email.');
  return new Error('It is not certain whether Gmail sent the email.');
}
