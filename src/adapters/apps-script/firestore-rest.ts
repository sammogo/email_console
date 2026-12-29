import type {
  JobDatabase,
  RecordChange,
  RecordQuery,
  SaveResult,
  StoredRecord,
} from '../../modules/sending/job-database.ts';
import { JobError, type JobProblem } from '../../modules/sending/job-problem.ts';
import { fromRestFields, toRest, toRestFields, type RestFields } from './firestore-values.ts';
import type { AppsScript } from './globals.ts';

/** What came back. An error inside the answer counts more than the code of the answer. */
interface Answer {
  /** 0 when there was no answer. */
  code: number;
  /** Google's name for the error, if there is one. */
  error?: unknown;
  /** Undefined when it is not JSON. */
  body?: unknown;
}

interface RestDocument {
  name: string;
  updateTime: string;
  fields?: RestFields;
}

/**
 * What Firestore answers when a condition on a record is not true: it was changed, created or
 * deleted. ABORTED means that somebody else is changing it right now. In our tests, the
 * emulator gave only the first two.
 */
const CHANGED: unknown[] = ['FAILED_PRECONDITION', 'ALREADY_EXISTS', 'NOT_FOUND', 'ABORTED'];

/** Uses Firestore's web requests, because the Firebase package does not work in Apps Script. */
export class FirestoreRest implements JobDatabase {
  readonly #apps: AppsScript;
  /** The start of the name of every record. */
  readonly #root: string;
  /** Apps Script gives bytes from -128 to 127, and a Uint8Array makes them 0 to 255. */
  readonly #readBytes = (base64: string) =>
    Uint8Array.from(this.#apps.Utilities.base64Decode(base64));

  constructor(apps: AppsScript, projectId: string) {
    this.#apps = apps;
    this.#root = `projects/${projectId}/databases/(default)/documents`;
  }

  find(query: RecordQuery): StoredRecord[] {
    const { collection, limit } = query;
    const after = 'after' in query ? query.after : undefined;
    const parts = collection.split('/');
    const collectionId = parts.pop();
    const parent = parts.map((part) => `/${encodeURIComponent(part)}`).join('');
    const answer = this.#post(`${parent}:runQuery`, {
      structuredQuery: {
        from: [{ collectionId }],
        ...(query.field !== undefined && { where: toFilter(query) }),
        ...(after !== undefined && this.#pageAfter(after)),
        limit,
      },
    });
    // An entry without a document only tells the time of reading.
    return understand(answer, (entries: { document?: RestDocument }[]) =>
      entries.flatMap(({ document }) => (document ? [this.#toFound(document)] : [])),
    );
  }

  read(paths: string[]): (StoredRecord | undefined)[] {
    const names = paths.map((path) => this.#nameOf(path));
    const answer = this.#post(':batchGet', { documents: names });
    return understand(answer, (entries: { found?: RestDocument; missing?: string }[]) => {
      // They come in any order.
      const found = new Map(
        entries.map((entry) =>
          entry.found
            ? [entry.found.name, this.#toRecord(entry.found)]
            : [entry.missing, undefined],
        ),
      );
      // A record that the answer forgets is not the same as one that does not exist.
      if (!names.every((name) => found.has(name))) throw new JobError('damaged-answer');
      return names.map((name) => found.get(name));
    });
  }

  save(changes: RecordChange[], removed: string[] = []): SaveResult {
    const updates = changes.map(({ path, updateTime, data }) => ({
      update: { name: this.#nameOf(path), fields: toRestFields(data) },
      updateMask: { fieldPaths: Object.keys(data).map(quoted) },
      currentDocument: updateTime === undefined ? { exists: false } : { updateTime },
    }));
    const writes = [...updates, ...removed.map((path) => ({ delete: this.#nameOf(path) }))];
    const answer = this.#post(':commit', { writes });
    if (CHANGED.includes(answer.error)) return { status: 'changed' };
    const problem = problemOf(answer);
    if (problem && problem !== 'no-answer') throw new JobError(problem);
    // From here on, Firestore may have saved the changes, even if its answer is damaged.
    const results = (answer.body as { writeResults?: { updateTime?: unknown }[] } | undefined)
      ?.writeResults;
    const all = Array.isArray(results) ? results.map((result) => result?.updateTime) : [];
    // The deleted records come last, and have no time.
    const updateTimes = all.slice(0, changes.length);
    if (problem || all.length !== writes.length || !updateTimes.every(isText)) {
      throw new JobError('maybe-saved');
    }
    return { status: 'saved', updateTimes };
  }

  #post(address: string, body: object): Answer {
    const url = `https://firestore.googleapis.com/v1/${this.#root}${address}`;
    const options = {
      method: 'post' as const,
      contentType: 'application/json',
      headers: { Authorization: `Bearer ${this.#apps.ScriptApp.getOAuthToken()}` },
      payload: JSON.stringify(body),
      // Otherwise the error would contain a part of the answer.
      muteHttpExceptions: true,
    };
    try {
      const response = this.#apps.UrlFetchApp.fetch(url, options);
      return readAnswer(response.getResponseCode(), response.getContentText());
    } catch {
      return { code: 0 };
    }
  }

  /** Firestore has an index for this order by itself, also together with one compared field. */
  #pageAfter(path: string): object {
    const values = [{ referenceValue: this.#nameOf(path) }];
    return {
      orderBy: [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }],
      ...(path && { startAt: { values, before: false } }),
    };
  }

  #nameOf(path: string): string {
    return `${this.#root}/${path}`;
  }

  /** Without data when a value in it is of an unknown kind. */
  #toFound({ fields, ...document }: RestDocument): StoredRecord {
    const record = this.#toRecord(document);
    try {
      return { ...record, data: fromRestFields(fields, this.#readBytes) };
    } catch {
      return record;
    }
  }

  #toRecord({ name, updateTime, fields }: RestDocument): StoredRecord {
    if (!name.startsWith(this.#nameOf('')) || !isText(updateTime)) {
      throw new JobError('damaged-answer');
    }
    const path = name.slice(this.#nameOf('').length);
    try {
      return { path, updateTime, data: fromRestFields(fields, this.#readBytes) };
    } catch {
      throw new JobError('damaged-record');
    }
  }
}

const isText = (value: unknown): value is string => typeof value === 'string';

/** Every field name may be written like this, also one with special characters. */
const quoted = (field: string): string => `\`${field.replace(/[\\`]/g, '\\$&')}\``;

function toFilter(query: Extract<RecordQuery, { field: string }>): object {
  const comparison =
    'from' in query
      ? { op: 'GREATER_THAN_OR_EQUAL', value: toRest(query.from) }
      : { op: 'EQUAL', value: toRest(query.is) };
  return { fieldFilter: { field: { fieldPath: quoted(query.field) }, ...comparison } };
}

function readAnswer(code: number, text: string): Answer {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    // The error of JSON.parse() repeats a part of the answer.
    return { code };
  }
  // Answers to reading are lists, and an error can also come after some good entries.
  const entries = [body].flat() as ({ error?: { code?: unknown; status?: unknown } } | null)[];
  const error = entries.find((entry) => entry?.error)?.error;
  return error ? { code: Number(error.code), error: error.status, body } : { code, body };
}

function problemOf({ code }: Answer): JobProblem | undefined {
  if (code === 200) return undefined;
  if (code === 429) return 'free-limit';
  if (code === 401 || code === 403) return 'no-permission';
  if (code === 400 || code === 404) return 'refused-request';
  return 'no-answer';
}

/** Reads the entries of an answer. Anything unexpected outside of a record is a damaged answer. */
function understand<Entry, Result>(answer: Answer, read: (entries: Entry[]) => Result): Result {
  const problem = problemOf(answer);
  if (problem) throw new JobError(problem);
  try {
    return read(answer.body as Entry[]);
  } catch (error) {
    throw error instanceof JobError ? error : new JobError('damaged-answer');
  }
}
