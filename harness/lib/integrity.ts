/** Finds shortcuts that make the quality gates pass without real testing. */
import ts from 'typescript';
import type { FileContent, Problem } from './private-data.ts';
import { hashText } from './workspace.ts';

export interface Gates {
  coverage: number;
  mutationScore: number;
  coverageExclusions: { path: string; reason: string }[];
  criticalCode: string[];
}

/** Changing any of these needs the project owner's approval. */
export const GATE_FILES = [
  'harness/gates.json',
  'vitest.config.ts',
  'vitest.rules.config.ts',
  'stryker.config.mjs',
  'eslint.config.js',
  'playwright.config.ts',
  'tsconfig.json',
  '.dependency-cruiser.cjs',
  '.prettierrc.json',
  '.prettierignore',
  '.githooks/pre-commit',
  'harness/private-data-allowlist.json',
  'package.json',
];

const SHORTCUTS: { pattern: RegExp; message: string }[] = [
  {
    pattern: /\b(v8|c8|istanbul|node:coverage)\s+(ignore|disable)\b/,
    message: 'Coverage must not be ignored. Test this code or remove it.',
  },
  {
    pattern: /\bStryker\s+(disable|restore)\b/i,
    message: 'Mutation testing must not be turned off. Improve the test.',
  },
  { pattern: /@ts-(ignore|nocheck)\b/, message: 'Fix the type error instead of hiding it.' },
  {
    pattern: /eslint[-]disable(?!.*\s--\s+\S.{9,})/,
    message: 'Explain why the lint rule is turned off: "-- reason".',
  },
];

const RUNNERS = new Set(['it', 'test']);
const GROUPS = new Set(['describe', 'suite']);
const FORBIDDEN = new Set(['skip', 'only', 'todo', 'skipIf', 'runIf', 'fails', 'fail', 'fixme']);
const FORBIDDEN_ALIASES = new Set(['xit', 'xtest', 'xdescribe', 'fit', 'fdescribe']);

/** Splits `it.each(...)('name', fn)` into its first name and the parts after it. */
function calledName(expression: ts.Expression): { base: string; parts: string[] } {
  const parts: string[] = [];
  let current: ts.Expression = expression;
  for (;;) {
    if (ts.isPropertyAccessExpression(current)) {
      parts.unshift(current.name.text);
      current = current.expression;
    } else if (ts.isCallExpression(current)) {
      current = current.expression;
    } else if (ts.isTaggedTemplateExpression(current)) {
      current = current.tag;
    } else {
      return { base: ts.isIdentifier(current) ? current.text : '', parts };
    }
  }
}

function containsCheck(node: ts.Node): boolean {
  if (ts.isCallExpression(node) && /^(expect|assert)/.test(calledName(node.expression).base)) {
    return true;
  }
  return ts.forEachChild(node, (child) => containsCheck(child) || undefined) ?? false;
}

function findTestProblems({ path, content }: FileContent): Problem[] {
  const source = ts.createSourceFile(path, content, ts.ScriptTarget.Latest, true);
  const problems: Problem[] = [];
  const add = (node: ts.Node, message: string) => {
    const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
    problems.push({ path, line, message });
  };

  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const { base, parts } = calledName(node.expression);
      const isTest = RUNNERS.has(base) && !parts.includes('describe');
      const callback = node.arguments.find(
        (argument) => ts.isArrowFunction(argument) || ts.isFunctionExpression(argument),
      );
      const known = RUNNERS.has(base) || GROUPS.has(base);
      const outermost = !ts.isPropertyAccessExpression(node.parent) && !isCallee(node);
      if (outermost && (FORBIDDEN_ALIASES.has(base) || (known && hasForbidden(parts)))) {
        add(node, 'Tests must not be skipped, focused or marked as failing.');
      } else if (isTest && callback && isTestBody(parts) && !containsCheck(callback)) {
        add(node, 'This test checks nothing. Add an expect().');
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return problems;
}

function isCallee(node: ts.CallExpression): boolean {
  return ts.isCallExpression(node.parent) && node.parent.expression === node;
}

function hasForbidden(parts: readonly string[]): boolean {
  return parts.some((part) => FORBIDDEN.has(part));
}

/** Calls such as test.beforeEach() or test.use() are setup, not tests. */
function isTestBody(parts: readonly string[]): boolean {
  return parts.every((part) => ['each', 'for', 'concurrent', 'sequential'].includes(part));
}

export function findShortcuts(file: FileContent): Problem[] {
  const problems: Problem[] = [];
  file.content.split('\n').forEach((text, index) => {
    for (const { pattern, message } of SHORTCUTS) {
      if (pattern.test(text)) {
        problems.push({ path: file.path, line: index + 1, message });
      }
    }
  });
  if (/\.(test|spec)\.tsx?$/.test(file.path)) {
    problems.push(...findTestProblems(file));
  }
  return problems;
}

export function findWeakGates(gates: Gates): string[] {
  const problems: string[] = [];
  if (gates.coverage !== 100) problems.push('Unit test coverage must be 100%.');
  if (gates.mutationScore < 90) problems.push('The mutation score must be at least 90%.');
  if (gates.criticalCode.length === 0) problems.push('The critical code list must not be empty.');
  for (const { path, reason } of gates.coverageExclusions) {
    if (reason.trim().length < 10) problems.push(`Explain why ${path} is not covered.`);
  }
  return problems;
}

/** Fingerprints the gate settings, so any change can be noticed. */
export function lockGates(read: (path: string) => string | undefined): Record<string, string> {
  return Object.fromEntries(
    GATE_FILES.map((path) => {
      const text = read(path) ?? '';
      return [path, hashText(path === 'package.json' ? readScripts(text) : text)];
    }),
  );
}

/** New packages are allowed, but the commands that run the gates must stay the same. */
function readScripts(packageJson: string): string {
  return JSON.stringify((JSON.parse(packageJson) as { scripts?: unknown }).scripts ?? {});
}

export function findChangedGates(
  approved: Readonly<Record<string, string>>,
  current: Readonly<Record<string, string>>,
): string[] {
  return Object.keys(current)
    .filter((path) => approved[path] !== current[path])
    .map((path) => `${path} changed without the project owner's approval.`);
}
