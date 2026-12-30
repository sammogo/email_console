import type { Clock } from '../../shared/clock.ts';
import type { StopWatching, Watcher } from '../../shared/watcher.ts';
import { isDailyLimit } from './daily-limit.ts';

/** The last run stopped because the emails of one day are used up. */
export interface LimitReached {
  /** By then at the latest, an email can be sent again. */
  until: Date;
  /** The limit of the owner in that run. After she changes it, this report is out of date. */
  dailyLimit?: number;
  /** The campaigns that still have emails to send, in the order of sending. */
  queue: { campaignId: string; emails: number }[];
}

/** A connected Gmail account, as its copy of the cloud job reported it. */
export interface Sender {
  /** The SHA-256 value of the address. */
  id: string;
  /** Empty when the entry is damaged. */
  email: string;
  /** Missing when the entry is damaged. */
  lastRunAt: Date | undefined;
  /** Missing when the entry is damaged. */
  emailsLeft: number | undefined;
  /** Missing when the last run did not reach a limit, and when it is damaged. */
  limitReached?: LimitReached;
}

export interface SenderStore {
  /** All connected accounts, in any order. */
  list(): Promise<Sender[]>;
  /** The chosen account, which may not be connected any more. */
  chosenId(): Promise<string | undefined>;
  /** Reads one account. Gives undefined when it is not connected. */
  get(id: string): Promise<Sender | undefined>;
  watchChosenId(watcher: Watcher<string | undefined>): StopWatching;
  /** Gives undefined when this account is not connected. */
  watchSender(id: string, watcher: Watcher<Sender | undefined>): StopWatching;
  /** Replaces the choice. When two devices choose, the last one wins. */
  choose(id: string): Promise<void>;
}

export interface SenderServices {
  senders: SenderStore;
  clock: Clock;
}

interface Problem {
  /** Why nothing is sent, in plain words for the owner. */
  reason: string;
  /** What she can do about it. */
  nextStep: string;
}

/** Whether the chosen account can send. Every problem has a text that any screen can show. */
export type SendingCheck =
  | { status: 'ready'; sender: Sender }
  | ({ status: 'none-chosen' | 'not-connected' } & Problem)
  | ({ status: 'not-responding'; sender: Sender } & Problem);

export interface SendingAccount {
  sender: Sender;
  chosen: boolean;
  /** Only an account that responds can be chosen. */
  responding: boolean;
}

export interface SendingAccounts {
  /** The accounts to show, sorted by address. */
  accounts: SendingAccount[];
  check: SendingCheck;
}

export interface ChooseResult {
  status: 'chosen' | 'not-connected' | 'not-responding';
  /** The accounts as they are afterwards. */
  sending: SendingAccounts;
}

const RESPONDS_WITHIN = 60 * 60_000;
const HIDDEN_AFTER = 30 * 24 * 60 * 60_000;

/** Returns nothing when it is damaged, because half of it could promise a wrong date. */
function readLimitReached(saved: unknown): LimitReached | undefined {
  const { until, dailyLimit, queue } = (saved ?? {}) as Partial<
    Record<keyof LimitReached, unknown>
  >;
  const isWhole =
    until instanceof Date &&
    Array.isArray(queue) &&
    (queue as (Record<string, unknown> | null)[]).every(
      (one) => typeof one?.['campaignId'] === 'string' && Number.isSafeInteger(one['emails']),
    );
  if (!isWhole) return undefined;
  return {
    ...(isDailyLimit(dailyLimit) && { dailyLimit }),
    until,
    queue: queue as LimitReached['queue'],
  };
}

/** Checks the fields of a saved entry, with the dates as Date. */
export function readSender(id: string, data: Record<string, unknown>): Sender {
  const { email, lastRunAt, emailsLeft } = data;
  const limitReached = readLimitReached(data['limitReached']);
  return {
    ...(limitReached && { limitReached }),
    id,
    email: typeof email === 'string' ? email : '',
    lastRunAt: lastRunAt instanceof Date ? lastRunAt : undefined,
    emailsLeft:
      Number.isInteger(emailsLeft) && Number(emailsLeft) >= 0 ? Number(emailsLeft) : undefined,
  };
}

/**
 * The time comes from the device of the owner, which can be a little behind the cloud. So a last
 * run in the near future is fine, but one further away tells nothing.
 */
function isResponding({ email, lastRunAt, emailsLeft }: Sender, now: Date): boolean {
  if (!email || !lastRunAt || emailsLeft === undefined) return false;
  return Math.abs(now.getTime() - lastRunAt.getTime()) <= RESPONDS_WITHIN;
}

const isHidden = ({ lastRunAt }: Sender, now: Date) =>
  lastRunAt !== undefined && now.getTime() - lastRunAt.getTime() >= HIDDEN_AFTER;

/** The only answer to "can the chosen account send?". */
export function checkSending(
  senders: Sender[],
  chosenId: string | undefined,
  now: Date,
): SendingCheck {
  if (chosenId === undefined) {
    return {
      status: 'none-chosen',
      reason: 'No sending account is chosen, so nothing can be sent.',
      nextStep: 'Choose the account that sends your emails under "Sending account" in Settings.',
    };
  }
  const sender = senders.find(({ id }) => id === chosenId);
  if (!sender) {
    return {
      status: 'not-connected',
      reason: 'The chosen sending account is not connected, so nothing can be sent.',
      nextStep:
        'Choose another account under "Sending account" in Settings, or ask the person who set up the Email Console to connect it again.',
    };
  }
  if (!isResponding(sender, now)) {
    return {
      status: 'not-responding',
      sender,
      reason: 'The chosen sending account is not responding, so nothing is being sent.',
      nextStep:
        'This can be a short problem. Check that the date and time on this device are right, and look again in an hour. If nothing changes, choose another account in Settings, or ask the person who set up the Email Console for help.',
    };
  }
  return { status: 'ready', sender };
}

function toAccounts(senders: Sender[], chosenId: string | undefined, now: Date): SendingAccounts {
  return {
    accounts: senders
      .filter((sender) => sender.id === chosenId || !isHidden(sender, now))
      .sort((a, b) => a.email.localeCompare(b.email))
      .map((sender) => ({
        sender,
        chosen: sender.id === chosenId,
        responding: isResponding(sender, now),
      })),
    check: checkSending(senders, chosenId, now),
  };
}

/** Reads the connected accounts and whether the chosen one can send. */
export async function loadSendingAccounts({
  senders,
  clock,
}: SenderServices): Promise<SendingAccounts> {
  const [all, chosenId] = await Promise.all([senders.list(), senders.chosenId()]);
  return toAccounts(all, chosenId, clock.now());
}

/** Looks at the account again first, because the screen can have been open for hours. */
export async function chooseSender(
  { senders, clock }: SenderServices,
  id: string,
): Promise<ChooseResult> {
  const [all, before] = await Promise.all([senders.list(), senders.chosenId()]);
  const now = clock.now();
  const check = checkSending(all, id, now);
  if (check.status === 'not-connected' || check.status === 'not-responding') {
    return { status: check.status, sending: toAccounts(all, before, now) };
  }
  await senders.choose(id);
  return { status: 'chosen', sending: toAccounts(all, id, now) };
}
