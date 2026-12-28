import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadTracker, runTicketCommand, saveTracker } from './ticket-command.ts';
import type { Ticket } from './tickets.ts';

let folder: string;
let trackerPath: string;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'tracker-'));
  trackerPath = join(folder, 'tickets.json');
});
afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

const ticket = (id: string, dependsOn: string[] = []): Ticket => ({
  id,
  title: `Title ${id}`,
  path: `docs/${id}.md`,
  dependsOn,
  requirements: [],
  critical: false,
  hash: 'h',
  blockingQuestions: [],
});
const tickets = [ticket('EC-001'), ticket('EC-002', ['EC-001'])];

const run = (command: string, mayApprove = false) =>
  runTicketCommand(command.split(' ').filter(Boolean), {
    tickets,
    trackerPath,
    evidence: () => ({
      verify: { mode: 'full', ok: true, fingerprint: 'f', checks: [] },
      fingerprint: 'f',
    }),
    now: () => '2026-01-01T00:00:00.000Z',
    mayApprove,
  });

describe('ticket commands', () => {
  it('takes tickets from draft to done and survives restarts', () => {
    expect(run('list')).toBe(
      'EC-001  draft        Title EC-001\nEC-002  draft        Title EC-002',
    );
    expect(run('next')).toBe('No ticket is ready.');
    expect(run('approve EC-001 EC-002', true)).toBe(
      'EC-001  approved     Title EC-001\nEC-002  approved     Title EC-002',
    );
    expect(run('next')).toBe('EC-001  approved     Title EC-001\ndocs/EC-001.md');
    expect(run('start EC-001')).toBe('EC-001  in_progress  Title EC-001');
    expect(run('next')).toContain('EC-001  in_progress');
    expect(run('fail EC-001 Two tests failed')).toContain('in_progress');
    expect(loadTracker(trackerPath)['EC-001']?.history.at(-1)?.note).toBe('Two tests failed');
    expect(run('submit EC-001')).toContain('qa');
    expect(run('pass EC-001')).toContain('done');
    expect(run('next')).toContain('EC-002  approved');
  });

  it('keeps approving for the project owner, but not unblocking and correcting', () => {
    expect(() => run('approve EC-001')).toThrow('Only the project owner can approve a ticket.');
    run('approve EC-001', true);
    run('start EC-001');
    for (const reason of ['a', 'b', 'c']) run(`fail EC-001 ${reason}`);
    for (const plan of ['one', 'two']) {
      expect(run(`unblock EC-001 Plan ${plan}`)).toContain('in_progress');
      for (const reason of ['a', 'b', 'c']) run(`fail EC-001 ${reason}`);
    }
    expect(() => run('unblock EC-001 Plan three')).toThrow('was unblocked 2 times');
    expect(run('unblock EC-001 Plan three', true)).toContain('in_progress');

    const first = tickets[0]!;
    tickets[0] = { ...first, hash: 'edited' };
    try {
      expect(run('revise EC-001 Clearer words')).toContain('approved');
    } finally {
      tickets[0] = first;
    }
  });

  it('approves all drafts except those with a blocking question', () => {
    const asked = { ...ticket('EC-003'), blockingQuestions: ['Which one?'] };
    tickets.push(asked);
    try {
      expect(() => run('approve all')).toThrow('Only the project owner can approve a ticket.');
      run('approve EC-001', true);
      run('start EC-001');
      expect(run('approve all', true)).toBe('EC-002  approved     Title EC-002');
      expect(run('list')).toBe(
        'EC-001  in_progress  Title EC-001\nEC-002  approved     Title EC-002\nEC-003  draft        Title EC-003',
      );
      expect(run('approve all', true)).toBe('There is no draft to approve.');
    } finally {
      tickets.pop();
    }
  });

  it('approves nothing when one ticket in the list is wrong', () => {
    expect(() => run('approve EC-001 EC-999', true)).toThrow('There is no ticket "EC-999".');
    expect(existsSync(trackerPath)).toBe(false);
  });

  it('shows help', () => {
    expect(run('')).toContain('Usage: npm run ticket');
    expect(run('dance')).toContain('Usage: npm run ticket');
    expect(() => run('start')).toThrow('There is no ticket "".');
  });
});

describe('saving', () => {
  it('ignores a half-written temporary file', () => {
    saveTracker(trackerPath, {});
    writeFileSync(`${trackerPath}.tmp`, '{"EC-0');
    expect(loadTracker(trackerPath)).toEqual({});
    saveTracker(trackerPath, {});
    expect(readFileSync(trackerPath, 'utf8')).toBe('{}\n');
    expect(existsSync(`${trackerPath}.tmp`)).toBe(false);
  });

  it('reports a damaged file instead of losing progress', () => {
    writeFileSync(trackerPath, '{"EC-0');
    expect(() => loadTracker(trackerPath)).toThrow('is damaged. Restore it from git.');
  });
});
