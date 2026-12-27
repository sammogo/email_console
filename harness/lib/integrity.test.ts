import { describe, expect, it } from 'vitest';
import {
  GATE_FILES,
  findChangedGates,
  findShortcuts,
  findWeakGates,
  lockGates,
  type Gates,
} from './integrity.ts';

const messages = (content: string, path = 'src/a.test.ts') =>
  findShortcuts({ path, content }).map(({ line, message }) => `${line}: ${message}`);

const SKIPPED = 'Tests must not be skipped, focused or marked as failing.';
const EMPTY = 'This test checks nothing. Add an expect().';

describe('findShortcuts in any code', () => {
  it.each([
    ['/* v8 ' + 'ignore next */', 'Coverage must not be ignored. Test this code or remove it.'],
    ['/* istanbul ' + 'ignore if */', 'Coverage must not be ignored. Test this code or remove it.'],
    ['// Stryker ' + 'disable all', 'Mutation testing must not be turned off. Improve the test.'],
    ['// @ts-' + 'ignore', 'Fix the type error instead of hiding it.'],
    ['// @ts-' + 'nocheck', 'Fix the type error instead of hiding it.'],
    [
      '// eslint-' + 'disable-next-line eqeqeq',
      'Explain why the lint rule is turned off: "-- reason".',
    ],
    [
      '// eslint-' + 'disable-line eqeqeq -- no',
      'Explain why the lint rule is turned off: "-- reason".',
    ],
  ])('rejects %s', (text, message) => {
    expect(messages(`const a = 1;\n${text}`, 'src/a.ts')).toEqual([`2: ${message}`]);
  });

  it('allows explained lint exceptions and normal code', () => {
    const text = '// eslint-' + 'disable-next-line eqeqeq -- null and undefined are the same here';
    expect(messages(`${text}\nconst ignore = 'it is ignored';`, 'src/a.ts')).toEqual([]);
  });

  it('looks for skipped tests only in test files', () => {
    expect(messages('it.skip("a", () => {});', 'src/a.ts')).toEqual([]);
  });
});

describe('findShortcuts in tests', () => {
  it.each([
    'it.skip("a", () => { expect(1).toBe(1); });',
    'it.only("a", () => { expect(1).toBe(1); });',
    'it.todo("a");',
    'test.fixme("a", () => { expect(1).toBe(1); });',
    'test.skip();',
    'it.skipIf(true)("a", () => { expect(1).toBe(1); });',
    'it.skip.each([1])("a", () => { expect(1).toBe(1); });',
    'describe.only("a", () => {});',
    'test.describe.skip("a", () => {});',
    'xit("a", () => { expect(1).toBe(1); });',
    'fdescribe("a", () => {});',
  ])('rejects %s', (code) => {
    expect(messages(`\n${code}`)).toEqual([`2: ${SKIPPED}`]);
  });

  it.each([
    'it("a", () => {});',
    'test("a", function () { run(); });',
    'it.each([1])("a", (n) => { run(n); });',
    'it.each`a\n${1}`("a", () => { run(); });',
    'describe("a", () => { it("b", async () => { await run(); }); });',
  ])('rejects a test without checks: %s', (code) => {
    expect(messages(code).map((text) => text.replace(/^\d+: /, ''))).toEqual([EMPTY]);
  });

  it.each([
    'it("a", () => { expect(1).toBe(1); });',
    'it("a", async () => { await expect(run()).resolves.toBe(1); });',
    'it("a", () => { expect.soft(1).toBe(1); });',
    'it("a", () => { assertValid(run()); });',
    'it("a", () => { [1].forEach((n) => { expect(n).toBe(1); }); });',
    'it.each([1])("a", (n) => { expect(n).toBe(1); });',
    'test.beforeEach(async () => { await reset(); });',
    'test.describe("a", () => { setup(); });',
    'describe("a", () => { setup(); });',
    'items.only(() => {}); (() => {})(); skip();',
    'it("a", sharedTest);',
  ])('accepts %s', (code) => {
    expect(messages(code)).toEqual([]);
  });

  it('checks browser tests too', () => {
    expect(messages('test("a", async () => {});', 'tests/e2e/a.spec.ts')).toEqual([`1: ${EMPTY}`]);
  });
});

describe('gate settings', () => {
  const gates: Gates = {
    coverage: 100,
    mutationScore: 90,
    coverageExclusions: [{ path: 'a.ts', reason: 'Only starts the app.' }],
    criticalCode: ['src/**'],
  };

  it('accepts the agreed limits', () => {
    expect(findWeakGates(gates)).toEqual([]);
  });

  it('rejects weaker limits', () => {
    expect(
      findWeakGates({
        coverage: 99,
        mutationScore: 89,
        coverageExclusions: [{ path: 'a.ts', reason: ' short    ' }],
        criticalCode: [],
      }),
    ).toEqual([
      'Unit test coverage must be 100%.',
      'The mutation score must be at least 90%.',
      'The critical code list must not be empty.',
      'Explain why a.ts is not covered.',
    ]);
  });

  it('notices changed and missing settings files', () => {
    const read = (path: string) =>
      path === 'package.json' ? '{"scripts":{"verify":"a"}}' : `content of ${path}`;
    const approved = lockGates(read);
    expect(Object.keys(approved)).toEqual(GATE_FILES);
    expect(findChangedGates(approved, approved)).toEqual([]);

    const current = lockGates((path) => (path === 'tsconfig.json' ? undefined : read(path)));
    expect(findChangedGates(approved, current)).toEqual([
      "tsconfig.json changed without the project owner's approval.",
    ]);
    expect(findChangedGates({}, current)).toHaveLength(GATE_FILES.length);
  });

  it('allows new packages but not changed commands', () => {
    const lock = (packageJson: string) =>
      lockGates((path) => (path === 'package.json' ? packageJson : ''));
    const approved = lock('{"scripts":{"verify":"a"}}');
    const withPackage = lock('{"scripts":{"verify":"a"},"dependencies":{"zod":"1"}}');
    expect(findChangedGates(approved, withPackage)).toEqual([]);
    for (const changed of ['{"scripts":{"verify":"true"}}', '{}']) {
      expect(findChangedGates(approved, lock(changed))).toEqual([
        "package.json changed without the project owner's approval.",
      ]);
    }
  });
});
