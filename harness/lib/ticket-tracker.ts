/** Decides which status changes are allowed for a ticket. */
import type { VerifySummary } from './checks.ts';
import type { Ticket } from './tickets.ts';

export const STATUSES = ['draft', 'approved', 'in_progress', 'qa', 'done', 'blocked'] as const;
export type Status = (typeof STATUSES)[number];

export interface Entry {
  status: Status;
  failures: number;
  /** The ticket text that the project owner approved. */
  ticketHash: string;
  history: { at: string; status: Status; note: string }[];
}

export type Tracker = Readonly<Record<string, Entry>>;

export interface Evidence {
  verify: VerifySummary | undefined;
  fingerprint: string;
}

export const MAX_FAILURES = 3;
/** How often an unattended run may unblock the same ticket, so that it cannot go on forever. */
export const MAX_UNBLOCKS = 2;

export class TicketError extends Error {}

/** Editing a ticket after approval turns it back into a draft. */
export function statusOf(tracker: Tracker, ticket: Ticket): Status {
  const entry = tracker[ticket.id];
  if (!entry) return 'draft';
  return entry.status === 'done' || entry.ticketHash === ticket.hash ? entry.status : 'draft';
}

function requireStatus(tracker: Tracker, ticket: Ticket, ...allowed: Status[]): void {
  const status = statusOf(tracker, ticket);
  if (!allowed.includes(status)) {
    throw new TicketError(`${ticket.id} is "${status}", but must be "${allowed.join('" or "')}".`);
  }
}

function requireGates({ verify, fingerprint }: Evidence, id: string, full: boolean): string {
  const command = full ? `npm run verify:full -- ${id}` : 'npm run verify';
  if (!verify) throw new TicketError(`Run "${command}" first.`);
  if (!verify.ok) throw new TicketError(`The quality gates failed. Fix them and run "${command}".`);
  if (verify.fingerprint !== fingerprint) {
    throw new TicketError(`The code changed after the last check. Run "${command}" again.`);
  }
  if (full && verify.mode !== 'full') {
    throw new TicketError(`E2E and mutation tests are needed too. Run "${command}".`);
  }
  if (full && verify.ticket && verify.ticket !== id) {
    throw new TicketError(`The browser tests of ${verify.ticket} ran. Run "${command}".`);
  }
  return `Gates passed (${verify.mode}) for code ${fingerprint.slice(0, 12)}.`;
}

function move(
  tracker: Tracker,
  ticket: Ticket,
  status: Status,
  at: string,
  note: string,
  failures: number,
): Tracker {
  const history = [...(tracker[ticket.id]?.history ?? []), { at, status, note }];
  return { ...tracker, [ticket.id]: { status, failures, ticketHash: ticket.hash, history } };
}

export function approve(tracker: Tracker, ticket: Ticket, at: string): Tracker {
  requireStatus(tracker, ticket, 'draft');
  if (ticket.blockingQuestions.length > 0) {
    throw new TicketError(`Answer this first: ${ticket.blockingQuestions.join(' ')}`);
  }
  return move(tracker, ticket, 'approved', at, 'Approved by the project owner.', 0);
}

export function start(
  tracker: Tracker,
  ticket: Ticket,
  tickets: readonly Ticket[],
  at: string,
): Tracker {
  requireStatus(tracker, ticket, 'approved');
  const active = findActive(tracker, tickets);
  if (active) throw new TicketError(`Finish ${active.id} first.`);
  const missing = unfinishedDependencies(tracker, ticket, tickets);
  if (missing.length > 0) throw new TicketError(`Waiting for ${missing.join(', ')}.`);
  return move(tracker, ticket, 'in_progress', at, 'Work started.', 0);
}

export function submit(tracker: Tracker, ticket: Ticket, evidence: Evidence, at: string): Tracker {
  requireStatus(tracker, ticket, 'in_progress');
  const note = requireGates(evidence, ticket.id, false);
  return move(tracker, ticket, 'qa', at, note, tracker[ticket.id]!.failures);
}

export function pass(tracker: Tracker, ticket: Ticket, evidence: Evidence, at: string): Tracker {
  requireStatus(tracker, ticket, 'qa');
  const note = `QA passed. ${requireGates(evidence, ticket.id, true)}`;
  return move(tracker, ticket, 'done', at, note, tracker[ticket.id]!.failures);
}

export function fail(tracker: Tracker, ticket: Ticket, reason: string, at: string): Tracker {
  requireStatus(tracker, ticket, 'in_progress', 'qa');
  if (!reason.trim()) throw new TicketError('Explain what failed.');
  const failures = tracker[ticket.id]!.failures + 1;
  const status = failures >= MAX_FAILURES ? 'blocked' : 'in_progress';
  return move(tracker, ticket, status, at, reason.trim(), failures);
}

/** Starts a blocked ticket again with another approach. */
export function unblock(
  tracker: Tracker,
  ticket: Ticket,
  approach: string,
  at: string,
  limit: number,
): Tracker {
  requireStatus(tracker, ticket, 'blocked');
  if (!approach.trim()) throw new TicketError('Explain the new approach.');
  const blocks = tracker[ticket.id]!.history.filter(({ status }) => status === 'blocked').length;
  if (blocks > limit) {
    throw new TicketError(`${ticket.id} was unblocked ${limit} times. Report it and continue.`);
  }
  return move(tracker, ticket, 'in_progress', at, `Unblocked: ${approach.trim()}`, 0);
}

/** Keeps the approval of a ticket whose text was corrected during the build. */
export function revise(tracker: Tracker, ticket: Ticket, correction: string, at: string): Tracker {
  if (!tracker[ticket.id]) {
    throw new TicketError(`${ticket.id} was never approved by the project owner.`);
  }
  requireStatus(tracker, ticket, 'draft');
  if (!correction.trim()) throw new TicketError('Explain what was corrected.');
  if (ticket.blockingQuestions.length > 0) {
    throw new TicketError(`Answer this first: ${ticket.blockingQuestions.join(' ')}`);
  }
  return move(tracker, ticket, 'approved', at, `Corrected: ${correction.trim()}`, 0);
}

function unfinishedDependencies(
  tracker: Tracker,
  ticket: Ticket,
  tickets: readonly Ticket[],
): string[] {
  return ticket.dependsOn.filter((id) => {
    const dependency = tickets.find((other) => other.id === id);
    return !dependency || statusOf(tracker, dependency) !== 'done';
  });
}

export function findActive(tracker: Tracker, tickets: readonly Ticket[]): Ticket | undefined {
  return tickets.find((ticket) => ['in_progress', 'qa'].includes(statusOf(tracker, ticket)));
}

/** The first approved ticket whose dependencies are all done. */
export function findNext(tracker: Tracker, tickets: readonly Ticket[]): Ticket | undefined {
  return tickets.find(
    (ticket) =>
      statusOf(tracker, ticket) === 'approved' &&
      unfinishedDependencies(tracker, ticket, tickets).length === 0,
  );
}
