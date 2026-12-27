import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { codeFingerprint, hashText, listFiles } from './workspace.ts';

let root: string;
const write = (path: string, text: string) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'workspace-'));
  execFileSync('git', ['init', '-q'], { cwd: root });
  write('.gitignore', 'ignored.ts\n');
  write('ignored.ts', 'x');
  write('src/a.ts', 'one\ntwo');
  write('src/gone.ts', 'bye');
  execFileSync('git', ['add', '.'], { cwd: root, stdio: 'ignore' });
  write('src/new.ts', 'new');
  rmSync(join(root, 'src/gone.ts'));
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

it('lists tracked and new files, but not ignored or deleted ones', () => {
  expect(listFiles(root)).toEqual(['.gitignore', 'src/a.ts', 'src/new.ts']);
});

it('changes the fingerprint only when code changes', () => {
  const first = codeFingerprint(root);
  expect(first).toMatch(/^[0-9a-f]{64}$/);

  write('docs/tickets/a.md', 'text');
  write('README.md', 'text');
  write('harness/tickets.json', '{}');
  write('src/a.ts', 'one\r\ntwo');
  expect(codeFingerprint(root)).toBe(first);

  write('src/a.ts', 'one\nthree');
  const second = codeFingerprint(root);
  expect(second).not.toBe(first);

  write('src/b.ts', '');
  expect(codeFingerprint(root)).not.toBe(second);
});

it('hashes text the same way with both line endings', () => {
  expect(hashText('a\r\nb')).toBe(hashText('a\nb'));
  expect(hashText('a')).not.toBe(hashText('b'));
});
