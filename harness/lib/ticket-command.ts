/** The "npm run ticket" commands. */
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import * as tracking from './ticket-tracker.ts';
import type { Ticket } from './tickets.ts';

export interface CommandContext {
  tickets: readonly Ticket[];
  trackerPath: string;
  evidence: () => tracking.Evidence;
  now: () => string;
  /** True only when a person is typing in a terminal. */
  isPerson: boolean;
}

const HELP = `Usage: npm run ticket -- <command> [ticket] [reason]
  list                 Show every ticket and its status
  next                 Show the active ticket, or the next one to start
  start <id>           Start an approved ticket
  submit <id>          Hand over to QA (needs passing gates)
  pass <id>            Finish the ticket (needs passing full gates)
  fail <id> <reason>   Send back; the third failure blocks the ticket
Project owner only, in your own terminal:
  approve <id>...      Approve one or more tickets
  unblock <id>         Let a blocked ticket continue`;

export function loadTracker(path: string): tracking.Tracker {
  if (!existsSync(path)) return {};
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as tracking.Tracker;
  } catch {
    throw new tracking.TicketError(`${path} is damaged. Restore it from git.`);
  }
}

/** Replaces the file in one step, so a crash cannot leave it half-written. */
export function saveTracker(path: string, tracker: tracking.Tracker): void {
  const temporary = `${path}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(tracker, null, 2)}\n`);
  renameSync(temporary, path);
}

function describe(tracker: tracking.Tracker, ticket: Ticket): string {
  return `${ticket.id}  ${tracking.statusOf(tracker, ticket).padEnd(11)}  ${ticket.title}`;
}

export function runTicketCommand(args: readonly string[], context: CommandContext): string {
  const [command = 'help', id = '', ...words] = args;
  const { tickets, trackerPath, evidence, now, isPerson } = context;
  const tracker = loadTracker(trackerPath);

  const find = (wanted: string): Ticket => {
    const ticket = tickets.find((other) => other.id === wanted);
    if (!ticket) throw new tracking.TicketError(`There is no ticket "${wanted}".`);
    return ticket;
  };
  const save = (changed: tracking.Tracker, ...ids: string[]): string => {
    saveTracker(trackerPath, changed);
    return ids.map((changedId) => describe(changed, find(changedId))).join('\n');
  };
  const requirePerson = () => {
    if (!isPerson) {
      throw new tracking.TicketError(
        `Only the project owner can ${command} a ticket, in their own terminal.`,
      );
    }
  };

  switch (command) {
    case 'list':
      return tickets.map((ticket) => describe(tracker, ticket)).join('\n');
    case 'next': {
      const active = tracking.findActive(tracker, tickets);
      const next = active ?? tracking.findNext(tracker, tickets);
      return next ? `${describe(tracker, next)}\n${next.path}` : 'No ticket is ready.';
    }
    case 'start':
      return save(tracking.start(tracker, find(id), tickets, now()), id);
    case 'submit':
      return save(tracking.submit(tracker, find(id), evidence(), now()), id);
    case 'pass':
      return save(tracking.pass(tracker, find(id), evidence(), now()), id);
    case 'fail':
      return save(tracking.fail(tracker, find(id), words.join(' '), now()), id);
    case 'approve': {
      requirePerson();
      const ids = [id, ...words];
      const approved = ids.reduce(
        (current, each) => tracking.approve(current, find(each), now()),
        tracker,
      );
      return save(approved, ...ids);
    }
    case 'unblock':
      requirePerson();
      return save(tracking.unblock(tracker, find(id), now()), id);
    default:
      return HELP;
  }
}
