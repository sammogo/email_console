/** Lets several copies of the project take turns with something that only one can use at a time. */
import { readFileSync, rmSync, writeFileSync } from 'node:fs';

/**
 * Tries to take the turn, and returns false while another program has it. A turn that was never
 * given back, because its program was stopped, is free again.
 */
export function takeTurn(file: string, pid: number, isRunning: (pid: number) => boolean): boolean {
  try {
    // "wx" fails when the file exists, so two programs can never both succeed.
    writeFileSync(file, String(pid), { flag: 'wx' });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  const owner = ownerOf(file);
  // Trying again later also covers a program that takes the free turn first.
  if (owner !== undefined && !isRunning(owner)) rmSync(file, { force: true });
  return false;
}

/** Gives the turn back, but never the turn of another program. */
export function giveTurnBack(file: string, pid: number): void {
  if (ownerOf(file) === pid) rmSync(file, { force: true });
}

function ownerOf(file: string): number | undefined {
  try {
    return Number(readFileSync(file, 'utf8')) || undefined;
  } catch {
    return undefined;
  }
}
