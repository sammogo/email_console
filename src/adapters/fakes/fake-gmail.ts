import {
  DailyLimitError,
  TemporarySendError,
  type EmailMessage,
  type EmailSender,
} from '../../modules/sending/email-sender.ts';
import type { Clock } from '../../shared/clock.ts';

const DAY = 24 * 60 * 60 * 1000;

/** Records emails instead of sending them, and imitates Gmail's problems. */
export class FakeGmail implements EmailSender {
  readonly sent: (EmailMessage & { at: Date })[] = [];
  readonly #clock: Clock;
  readonly #dailyLimit: number;
  #problems: ('temporary' | 'crash')[] = [];

  constructor(clock: Clock, dailyLimit = 100) {
    this.#clock = clock;
    this.#dailyLimit = dailyLimit;
  }

  /** The next email is not sent, but a retry works. */
  failOnce(): void {
    this.#problems.push('temporary');
  }

  /** The next email is sent, but the program stops before it hears so. */
  crashAfterNextSend(): void {
    this.#problems.push('crash');
  }

  send(message: EmailMessage): void {
    const at = this.#clock.now();
    const today = this.sent.filter((email) => at.getTime() - email.at.getTime() < DAY);
    if (today.length >= this.#dailyLimit) throw new DailyLimitError('Daily limit reached.');

    const problem = this.#problems.shift();
    if (problem === 'temporary') throw new TemporarySendError('Try again later.');
    this.sent.push({ ...message, at });
    if (problem === 'crash') throw new Error('The program stopped after sending.');
  }
}
