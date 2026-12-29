/** What the sending logic needs from an email service. */
export interface EmailMessage {
  to: string;
  /** Shown to the customer instead of only the sending address. */
  senderName: string;
  subject: string;
  html: string;
  /** The same email for programs that do not show HTML. */
  text: string;
}

export interface EmailSender {
  /** Returns when the service has accepted the email, and throws otherwise. */
  send(message: EmailMessage): void;
}

/** The account may not send any more emails today. */
export class DailyLimitError extends Error {}

/** The email was not sent, and trying again later may work. */
export class TemporarySendError extends Error {}
