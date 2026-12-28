// Usage: npm run ticket -- list
import { existsSync, readFileSync } from 'node:fs';
import type { VerifySummary } from '../lib/checks.ts';
import { runTicketCommand } from '../lib/ticket-command.ts';
import { TicketError } from '../lib/ticket-tracker.ts';
import { parseTicket } from '../lib/tickets.ts';
import { codeFingerprint } from '../lib/workspace.ts';
import { readTicketFiles } from './ticket-files.ts';

const VERIFY = 'harness/state/verify.json';

try {
  const output = runTicketCommand(process.argv.slice(2), {
    // The harness tickets (H-01 to H-16) are recorded in docs/tickets/harness/README.md.
    tickets: readTicketFiles()
      .map(parseTicket)
      .filter(({ id }) => id.startsWith('EC-')),
    trackerPath: 'harness/tickets.json',
    evidence: () => ({
      verify: existsSync(VERIFY)
        ? (JSON.parse(readFileSync(VERIFY, 'utf8')) as VerifySummary)
        : undefined,
      fingerprint: codeFingerprint('.'),
    }),
    now: () => new Date().toISOString(),
    // The safety check (guard.ts) also stops the PO, Developer and QA agents.
    mayApprove: !process.env.HARNESS_ROLE,
  });
  console.log(output);
} catch (error) {
  if (!(error instanceof TicketError)) throw error;
  console.error(error.message);
  process.exit(1);
}
