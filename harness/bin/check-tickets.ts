// Usage: node harness/bin/check-tickets.ts [--coverage]
// Checks the ticket files. With --coverage, also requires a ticket for every must-have.
import { readFileSync } from 'node:fs';
import { checkTickets, findUncovered, parseRequirements, parseTicket } from '../lib/tickets.ts';
import { readTicketFiles } from './ticket-files.ts';

const files = readTicketFiles();
const requirements = parseRequirements(readFileSync('docs/product/requirements.md', 'utf8'));
const problems = checkTickets(files, requirements);
if (process.argv.includes('--coverage')) {
  const uncovered = findUncovered(requirements, files.map(parseTicket));
  problems.push(...uncovered.map((id) => `${id} is a must-have, but no ticket covers it.`));
}
if (problems.length > 0) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`${files.length} tickets and ${requirements.length} requirements are consistent.`);
