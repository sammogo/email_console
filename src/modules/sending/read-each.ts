import type { JobDatabase, StoredRecord } from './job-database.ts';
import { JobError } from './job-problem.ts';

/** Reads records in one call. A damaged one comes without data, so that it cannot hide the others. */
export function readEach(database: JobDatabase, paths: string[]): (StoredRecord | undefined)[] {
  if (paths.length === 0) return [];
  try {
    return database.read(paths);
  } catch (error) {
    if (!(error instanceof JobError && error.problem === 'damaged-record')) throw error;
    if (paths.length === 1) return [{ path: paths[0]!, updateTime: '', data: {} }];
    return paths.flatMap((path) => readEach(database, [path]));
  }
}
