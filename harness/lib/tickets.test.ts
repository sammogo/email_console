import { describe, expect, it } from 'vitest';
import {
  checkTickets,
  findUncovered,
  parseRequirements,
  parseTicket,
  readSection,
} from './tickets.ts';

const REQUIREMENTS = [
  { id: 'REQ-001', mustHave: true },
  { id: 'REQ-002', mustHave: true },
  { id: 'REQ-003', mustHave: false },
];

function product(id: string, change: (text: string) => string = (text) => text) {
  const content = `---
id: ${id}
title: Sign in
requirements: [REQ-001]
depends_on: []
critical: false
---
# ${id}: Sign in

## Goal
Let the owner in.

## User story
As the owner, I want to sign in.

## Acceptance criteria
- **AC-1** (unit): Given an approved account, when it signs in, then the panel opens.
- **AC-2** (e2e): Given another account, when it signs in, then access is denied.

## Test plan
Unit and browser tests.

## Edge cases
None.

## Out of scope
Passwords.

## Open questions
None.
`;
  return { path: `docs/tickets/${id}-sign-in.md`, content: change(content) };
}

const harness = (id: string, dependsOn = '') => ({
  path: `docs/tickets/harness/${id}-a.md`,
  content: `---\nid: ${id}\ntitle: A\ndepends_on: [${dependsOn}]\n---\n## Goal\na\n## Acceptance criteria\na\n## How to verify\na\n## Out of scope\na\n`,
});

const problemsOf = (change: (text: string) => string) =>
  checkTickets([product('EC-001', change)], REQUIREMENTS).map((text) =>
    text.replace('docs/tickets/EC-001-sign-in.md: ', ''),
  );

describe('parseTicket', () => {
  it('reads the header, blocking questions and fingerprint', () => {
    const file = product('EC-001', (text) =>
      text
        .replace('depends_on: []', 'depends_on: [EC-002, EC-003]')
        .replace('critical: false', 'critical: true')
        .replace(
          '## Open questions\nNone.',
          '## Open questions\n- [ ] BLOCKING: Who?\n- [x] BLOCKING: Old\n- [ ] Minor?',
        ),
    );
    const ticket = parseTicket(file);
    expect(ticket).toEqual({
      id: 'EC-001',
      title: 'Sign in',
      path: file.path,
      dependsOn: ['EC-002', 'EC-003'],
      requirements: ['REQ-001'],
      critical: true,
      hash: ticket.hash,
      blockingQuestions: ['Who?'],
    });
    const windows = { ...file, content: file.content.replaceAll('\n', '\r\n') };
    expect(parseTicket(windows)).toEqual(ticket);
  });

  it('copes with a missing header', () => {
    expect(parseTicket({ path: 'a.md', content: 'text' })).toMatchObject({
      id: '',
      title: '',
      dependsOn: [],
      requirements: [],
      critical: false,
    });
  });
});

describe('parseRequirements', () => {
  it('reads must-have and later requirements', () => {
    expect(
      parseRequirements(
        '### REQ-001 (must): Sign in\ntext\n### REQ-002 (later): SMS\n### REQ-3: x',
      ),
    ).toEqual([
      { id: 'REQ-001', mustHave: true },
      { id: 'REQ-002', mustHave: false },
    ]);
  });
});

describe('readSection', () => {
  it('returns the text of one section', () => {
    expect(readSection('# T\n## A\none\n\n## B\ntwo', 'A')).toBe('one');
    expect(readSection('# T\n## A\none', 'C')).toBeUndefined();
  });
});

describe('checkTickets', () => {
  it('accepts complete tickets, also with Windows line endings', () => {
    const second = product('EC-002', (text) =>
      text.replace('depends_on: []', 'depends_on: [EC-001]').replaceAll('\n', '\r\n'),
    );
    expect(checkTickets([product('EC-001'), second, harness('H-01')], REQUIREMENTS)).toEqual([]);
  });

  it.each([
    ['## Goal\nLet the owner in.', '', 'The section "## Goal" is missing or empty.'],
    ['Let the owner in.', '', 'The section "## Goal" is missing or empty.'],
    ['title: Sign in', 'title:', 'The title is missing.'],
    [
      'requirements: [REQ-001]',
      'requirements: []',
      'Link at least one requirement, such as REQ-001.',
    ],
    ['[REQ-001]', '[REQ-009]', 'REQ-009 is not in docs/product/requirements.md.'],
    ['**AC-2**', '**AC-3**', 'Expected AC-2 but found AC-3.'],
    [
      '(unit)',
      '(manual)',
      'Write criterion 1 as "- **AC-1** (unit|e2e|rules): Given ..., when ..., then ...".',
    ],
    ['depends_on: []', 'depends_on: [EC-009]', 'depends on EC-009, which does not exist.'],
    ['depends_on: []', 'depends_on: [EC-001]', 'circular dependency EC-001 → EC-001.'],
  ])('replacing %j with %j is rejected', (from, to, message) => {
    expect(problemsOf((text) => text.replace(from, to))).toEqual([message]);
  });

  it('rejects a ticket without acceptance criteria', () => {
    expect(problemsOf((text) => text.replace(/^- \*\*AC.*\n/gm, ''))).toEqual([
      'The section "## Acceptance criteria" is missing or empty.',
      'The ticket needs at least one acceptance criterion.',
    ]);
    expect(problemsOf((text) => text.replace('## Acceptance criteria', '## Criteria'))).toEqual([
      'The section "## Acceptance criteria" is missing or empty.',
      'The ticket needs at least one acceptance criterion.',
    ]);
  });

  it('rejects bad ids, wrong file names and duplicates', () => {
    expect(checkTickets([product('EC-1')], REQUIREMENTS)).toEqual([
      'docs/tickets/EC-1-sign-in.md: The id must look like EC-001 (product) or H-01 (harness).',
    ]);
    const copy = { ...product('EC-001'), path: 'docs/tickets/other.md' };
    expect(checkTickets([product('EC-001'), copy], REQUIREMENTS)).toEqual([
      'docs/tickets/other.md: EC-001 is already used by another ticket.',
      'docs/tickets/other.md: The file name must start with "EC-001-".',
    ]);
  });

  it('finds circles between several tickets', () => {
    const problems = checkTickets(
      [harness('H-01', 'H-02'), harness('H-02', 'H-03'), harness('H-03', 'H-02')],
      [],
    );
    expect(problems).toEqual([
      'docs/tickets/harness/H-02-a.md: circular dependency H-02 → H-03 → H-02.',
      'docs/tickets/harness/H-03-a.md: circular dependency H-03 → H-02 → H-03.',
    ]);
  });
});

describe('findUncovered', () => {
  it('lists only must-have requirements without a ticket', () => {
    expect(findUncovered(REQUIREMENTS, [parseTicket(product('EC-001'))])).toEqual(['REQ-002']);
  });
});
