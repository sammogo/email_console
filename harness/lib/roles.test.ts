import { expect, it } from 'vitest';
import { findOutsideChanges, isRole, mayChange, type Role } from './roles.ts';

const PATHS = [
  'docs/product/requirements.md',
  'docs/tickets/EC-001-a.md',
  'docs/tickets/_template.md',
  'docs/tickets/harness/H-01-a.md',
  'src/modules/a.ts',
  'src/modules/a.test.ts',
  'src/app/A.test.tsx',
  'tests/e2e/a.spec.ts',
  'tests/rules/a.test.ts',
  'firestore.rules',
  'package.json',
  'package-lock.json',
  'harness/gates.json',
  'harness/lib/a.test.ts',
  '.claude/settings.json',
  '.github/workflows/ci.yml',
  'vitest.config.ts',
  'AGENTS.md',
];

it.each<[Role, string[]]>([
  ['po', ['docs/product/requirements.md', 'docs/tickets/EC-001-a.md']],
  [
    'developer',
    [
      'src/modules/a.ts',
      'src/modules/a.test.ts',
      'src/app/A.test.tsx',
      'tests/rules/a.test.ts',
      'firestore.rules',
      'package.json',
      'package-lock.json',
    ],
  ],
  [
    'qa',
    ['src/modules/a.test.ts', 'src/app/A.test.tsx', 'tests/e2e/a.spec.ts', 'tests/rules/a.test.ts'],
  ],
  ['orchestrator', []],
])('%s may change only its own files', (role, allowed) => {
  expect(PATHS.filter((path) => mayChange(role, path))).toEqual(allowed);
});

it('recognizes roles', () => {
  expect(isRole('qa')).toBe(true);
  expect(isRole('helper')).toBe(false);
  expect(isRole(undefined)).toBe(false);
});

it('finds changed, new and deleted files outside the role', () => {
  const before = { 'src/a.ts': '1', 'src/b.ts': '1', 'src/a.test.ts': '1', 'harness/x.ts': '1' };
  const after = { 'src/a.ts': '2', 'src/a.test.ts': '2', 'src/c.ts': '1', 'harness/x.ts': '1' };
  expect(findOutsideChanges('qa', before, after)).toEqual(['src/a.ts', 'src/b.ts', 'src/c.ts']);
  expect(findOutsideChanges('developer', before, after)).toEqual([]);
});
