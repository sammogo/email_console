import {
  TemporarySendError,
  type EmailMessage,
  type EmailPicture,
  type EmailSender,
} from '../../modules/sending/email-sender.ts';
import { readMailError } from '../../modules/sending/hand-over.ts';
import { JobError } from '../../modules/sending/job-problem.ts';
import type { AppsScript, AppsScriptBlob } from './globals.ts';

/** Sends as the Gmail account that owns the timer. */
export class MailAppSender implements EmailSender {
  readonly #apps: AppsScript;
  /** The emails of a campaign share their pictures, so each one is converted only once. */
  readonly #blobs = new WeakMap<Uint8Array, AppsScriptBlob>();

  constructor(apps: AppsScript) {
    this.#apps = apps;
  }

  send({ to, senderName, subject, text, html, pictures = [] }: EmailMessage): void {
    const email = { to, name: senderName, subject, body: text, htmlBody: html };
    const images = pictures.map((picture) => [picture.name, this.#toBlob(picture)] as const);
    try {
      this.#apps.MailApp.sendEmail({
        ...email,
        ...(images.length > 0 && { inlineImages: Object.fromEntries(images) }),
      });
    } catch (error) {
      throw readMailError(error);
    }
  }

  #toBlob({ name, type, data }: EmailPicture): AppsScriptBlob {
    try {
      const blob =
        this.#blobs.get(data) ??
        // Apps Script wants a plain list with bytes from -128 to 127.
        this.#apps.Utilities.newBlob(Array.from(Int8Array.from(data)), type, name);
      this.#blobs.set(data, blob);
      return blob;
    } catch {
      throw new TemporarySendError('A picture could not be put into the email.');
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
