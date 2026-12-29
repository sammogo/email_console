import type { TemplatePicture } from '../templates/pictures.ts';

/** A picture inside the email. */
export interface EmailPicture extends Pick<TemplatePicture, 'data' | 'type'> {
  /** Unique in the email. The HTML shows the picture named "picture1" with `cid:picture1`. */
  name: string;
}

/** What the sending logic needs from an email service. */
export interface EmailMessage {
  to: string;
  /** Shown to the customer instead of only the sending address. */
  senderName: string;
  subject: string;
  html: string;
  /** The same email for programs that do not show HTML. */
  text: string;
  /** Missing when there are none. Every sender must put all of them inside the email. */
  pictures?: EmailPicture[];
}

export interface EmailSender {
  /** Returns when the service has accepted the email, and throws otherwise. */
  send(message: EmailMessage): void;
  /** How many emails this account may still send today. Throws when that is not known. */
  emailsLeft(): number;
}

/** The account may not send any more emails today. */
export class DailyLimitError extends Error {}

/** The email was not sent, and trying again later may work. */
export class TemporarySendError extends Error {}

/** The email was not sent, and trying again does not help. */
export class FailedSendError extends Error {}
