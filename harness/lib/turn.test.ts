import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { giveTurnBack, takeTurn } from './turn.ts';

let folder: string;
let file: string;
const running = () => true;
const stopped = () => false;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'turn-'));
  file = join(folder, 'turn');
});
afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

it('gives the turn to one program at a time', () => {
  expect(takeTurn(file, 1, running)).toBe(true);
  expect(takeTurn(file, 2, running)).toBe(false);
  expect(readFileSync(file, 'utf8')).toBe('1');
  giveTurnBack(file, 1);
  expect(takeTurn(file, 2, running)).toBe(true);
});

it('frees the turn of a program that was stopped', () => {
  takeTurn(file, 1, running);
  expect(takeTurn(file, 2, stopped)).toBe(false);
  expect(takeTurn(file, 2, stopped)).toBe(true);
});

it('waits while the other program has not written its number yet', () => {
  writeFileSync(file, '');
  expect(takeTurn(file, 2, stopped)).toBe(false);
  expect(existsSync(file)).toBe(true);
});

it('never gives back the turn of another program', () => {
  takeTurn(file, 1, running);
  giveTurnBack(file, 2);
  expect(readFileSync(file, 'utf8')).toBe('1');
  giveTurnBack(join(folder, 'missing'), 2);
  expect(existsSync(file)).toBe(true);
});

it('reports a folder that does not exist', () => {
  expect(() => takeTurn(join(folder, 'missing', 'turn'), 1, running)).toThrow('ENOENT');
});
