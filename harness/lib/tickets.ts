/** Reads Markdown tickets and checks that they are complete and consistent. */
import type { FileContent } from './private-data.ts';
import { hashText } from './workspace.ts';

export interface Ticket {
  id: string;
  title: string;
  path: string;
  dependsOn: string[];
  requirements: string[];
  critical: boolean;
  hash: string;
  /** Unanswered questions that stop the ticket from being approved. */
  blockingQuestions: string[];
}

export interface Requirement {
  id: string;
  mustHave: boolean;
}

const HARNESS_SECTIONS = ['Goal', 'Acceptance criteria', 'How to verify', 'Out of scope'];
const PRODUCT_SECTIONS = [
  'Goal',
  'User story',
  'Acceptance criteria',
  'Test plan',
  'Edge cases',
  'Out of scope',
  'Open questions',
];
const CRITERION = /^- \*\*(AC-\d+)\*\* \((unit|e2e|rules)\): Given .+, when .+, then .+/;

function readHeader(content: string): Map<string, string> {
  const header = /^---\n([\s\S]*?)\n---\n/.exec(content)?.[1] ?? '';
  return new Map(
    header.split('\n').map((line) => {
      const colon = line.indexOf(':');
      return [line.slice(0, colon).trim(), line.slice(colon + 1).trim()];
    }),
  );
}

const readList = (value = '') =>
  value
    .replace(/^\[|\]$/g, '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

export function readSection(content: string, name: string): string | undefined {
  const parts = content.split(/^## /m).slice(1);
  const section = parts.find((part) => part.split('\n', 1)[0]?.trim() === name);
  return section?.slice(section.indexOf('\n') + 1).trim();
}

export function parseTicket(file: FileContent): Ticket {
  const content = file.content.replaceAll('\r\n', '\n');
  const header = readHeader(content);
  return {
    id: header.get('id') ?? '',
    title: header.get('title') ?? '',
    path: file.path,
    dependsOn: readList(header.get('depends_on')),
    requirements: readList(header.get('requirements')),
    critical: header.get('critical') === 'true',
    hash: hashText(content),
    blockingQuestions: [...content.matchAll(/^- \[ \] BLOCKING: (.+)$/gm)].map(([, text]) => text!),
  };
}

export function parseRequirements(content: string): Requirement[] {
  return [...content.matchAll(/^### (REQ-\d{3}) \((must|later)\): \S/gm)].map(([, id, level]) => ({
    id: id!,
    mustHave: level === 'must',
  }));
}

function checkSections(content: string, names: readonly string[]): string[] {
  return names
    .filter((name) => !readSection(content, name))
    .map((name) => `The section "## ${name}" is missing or empty.`);
}

function checkCriteria(content: string): string[] {
  const lines = (readSection(content, 'Acceptance criteria') ?? '')
    .split('\n')
    .filter((line) => line.startsWith('- '));
  const problems: string[] = [];
  lines.forEach((line, index) => {
    const id = CRITERION.exec(line)?.[1];
    if (!id) {
      problems.push(
        `Write criterion ${index + 1} as "- **AC-${index + 1}** (unit|e2e|rules): Given ..., when ..., then ...".`,
      );
    } else if (id !== `AC-${index + 1}`) {
      problems.push(`Expected AC-${index + 1} but found ${id}.`);
    }
  });
  return lines.length > 0 ? problems : ['The ticket needs at least one acceptance criterion.'];
}

function findCircle(id: string, tickets: ReadonlyMap<string, Ticket>): string[] | undefined {
  const search = (current: string, path: string[]): string[] | undefined => {
    if (path.includes(current)) return current === id ? [...path, current] : undefined;
    for (const next of tickets.get(current)?.dependsOn ?? []) {
      const circle = search(next, [...path, current]);
      if (circle) return circle;
    }
    return undefined;
  };
  return search(id, []);
}

export function checkTickets(
  files: readonly FileContent[],
  requirements: readonly Requirement[],
): string[] {
  const problems: string[] = [];
  const tickets = new Map<string, Ticket>();
  const known = new Set(requirements.map(({ id }) => id));

  for (const file of files) {
    const ticket = parseTicket(file);
    const content = file.content.replaceAll('\r\n', '\n');
    const add = (message: string) => problems.push(`${file.path}: ${message}`);
    const name = file.path.slice(file.path.lastIndexOf('/') + 1);
    const isProduct = /^EC-\d{3}$/.test(ticket.id);

    if (!isProduct && !/^H-\d{2}$/.test(ticket.id)) {
      add('The id must look like EC-001 (product) or H-01 (harness).');
      continue;
    }
    if (tickets.has(ticket.id)) add(`${ticket.id} is already used by another ticket.`);
    tickets.set(ticket.id, ticket);
    if (!name.startsWith(`${ticket.id}-`)) add(`The file name must start with "${ticket.id}-".`);
    if (!ticket.title) add('The title is missing.');
    checkSections(content, isProduct ? PRODUCT_SECTIONS : HARNESS_SECTIONS).forEach(add);
    if (isProduct) {
      checkCriteria(content).forEach(add);
      if (ticket.requirements.length === 0) add('Link at least one requirement, such as REQ-001.');
      for (const id of ticket.requirements) {
        if (!known.has(id)) add(`${id} is not in docs/product/requirements.md.`);
      }
    }
  }

  for (const ticket of tickets.values()) {
    for (const id of ticket.dependsOn) {
      if (!tickets.has(id))
        problems.push(`${ticket.path}: depends on ${id}, which does not exist.`);
    }
    const circle = findCircle(ticket.id, tickets);
    if (circle) problems.push(`${ticket.path}: circular dependency ${circle.join(' → ')}.`);
  }
  return problems;
}

/** Lists must-have requirements that no product ticket covers. */
export function findUncovered(
  requirements: readonly Requirement[],
  tickets: readonly Ticket[],
): string[] {
  const covered = new Set(tickets.flatMap((ticket) => ticket.requirements));
  return requirements
    .filter(({ id, mustHave }) => mustHave && !covered.has(id))
    .map(({ id }) => id);
}
