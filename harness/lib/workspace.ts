/** Reads the project's files and gives the current code a fingerprint. */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Documents and ticket progress can change without invalidating test results. */
const NOT_CODE = /^docs\/|\.md$|^harness\/tickets\.json$/;

/** Lists tracked and new files, but not ignored or deleted ones. */
export function listFiles(root: string): string[] {
  const output = execFileSync('git', ['ls-files', '-z', '-co', '--exclude-standard'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  return [...new Set(output.split('\0'))]
    .filter((path) => path !== '' && existsSync(join(root, path)))
    .sort();
}

export function hashText(text: string): string {
  // Windows and Linux line endings must give the same result.
  return createHash('sha256').update(text.replaceAll('\r\n', '\n')).digest('hex');
}

export function codeFingerprint(root: string): string {
  const parts = listFiles(root)
    .filter((path) => !NOT_CODE.test(path))
    .map((path) => `${path}\0${hashText(readFileSync(join(root, path), 'utf8'))}`);
  return hashText(parts.join('\n'));
}
