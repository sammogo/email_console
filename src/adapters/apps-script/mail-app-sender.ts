import {
  FailedSendError,
  type EmailMessage,
  type EmailSender,
} from '../../modules/sending/email-sender.ts';
import { readMailError } from '../../modules/sending/hand-over.ts';
import { JobError } from '../../modules/sending/job-problem.ts';
import type { AppsScript } from './globals.ts';

/** Sends as the Gmail account that owns the timer. */
export class MailAppSender implements EmailSender {
  readonly #apps: AppsScript;

  constructor(apps: AppsScript) {
    this.#apps = apps;
  }

  send({ to, senderName, subject, text, html, pictures = [] }: EmailMessage): void {
    // EC-044 puts them inside the email. Until then, an email must not lose them silently.
    if (pictures.length > 0) throw new FailedSendError('Pictures cannot be sent yet.');
    try {
      this.#apps.MailApp.sendEmail({ to, name: senderName, subject, body: text, htmlBody: html });
    } catch (error) {
      throw readMailError(error);
    }
  }

  /**
   * How many emails Gmail still accepts today. Ask this before the first email of a run: it also
   * fails when the account did not allow sending.
   */
  emailsLeft(): number {
    try {
      return this.#apps.MailApp.getRemainingDailyQuota();
    } catch {
      throw new JobError('no-email-count');
    }
  }
}
