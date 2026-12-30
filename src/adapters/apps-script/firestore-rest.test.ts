import { describe, expect, it } from 'vitest';
import type { JobProblem } from '../../modules/sending/job-problem.ts';
import { FakeAppsScript } from '../fakes/fake-apps-script.ts';
import { FirestoreRest } from './firestore-rest.ts';

const ROOT = 'projects/demo-example-shop/databases/(default)/documents';
const URL_START = `https://firestore.googleapis.com/v1/${ROOT}`;
/** More precise than a Date. */
const TIME = '2026-01-05T09:00:00.123456789Z';
const LATER = '2026-01-05T09:00:01.000000001Z';
const SECRET = 'Ana Example, ana@example.com, made-up-token';

const setUp = () => {
  const apps = new FakeAppsScript();
  const database = new FirestoreRest(apps, 'demo-example-shop');
  const lastBody = () => JSON.parse(apps.requests.at(-1)!.options.payload) as unknown;
  return { apps, database, lastBody };
};
const failure = (code: number, status: string) => ({
  error: { code, status, message: `Problem with ${SECRET}` },
});
const ana = {
  name: `${ROOT}/campaigns/one/recipients/ana`,
  fields: { status: { stringValue: 'waiting' }, attempts: { integerValue: '0' } },
  createTime: TIME,
  updateTime: TIME,
};
const ANA = {
  path: 'campaigns/one/recipients/ana',
  updateTime: TIME,
  data: { status: 'waiting', attempts: 0 },
};
const waiting = {
  collection: 'campaigns/one/recipients',
  field: 'status',
  is: 'waiting',
  limit: 50,
};
const change = { path: ANA.path, updateTime: TIME, data: { status: 'sending' } };

/** What every kind of request does with an answer that is not a success. */
const FAILURES: [string, number, unknown, JobProblem][] = [
  ['too many requests', 429, failure(429, 'RESOURCE_EXHAUSTED'), 'free-limit'],
  ['an expired sign-in', 401, failure(401, 'UNAUTHENTICATED'), 'no-permission'],
  ['no access', 403, failure(403, 'PERMISSION_DENIED'), 'no-permission'],
  ['a request that is wrong', 400, failure(400, 'INVALID_ARGUMENT'), 'refused-request'],
  ['an unknown address', 404, '<html>Not found</html>', 'refused-request'],
];
/** After these, a save can have been done. */
const UNCLEAR: [string, number, unknown][] = [
  ['a server error', 500, failure(500, 'INTERNAL')],
  ['a server that is not available', 503, failure(503, 'UNAVAILABLE')],
  ['a server that took too long', 504, failure(504, 'DEADLINE_EXCEEDED')],
  ['a server error without details', 502, `<html>${SECRET}</html>`],
  ['an error without a code', 200, { error: {} }],
];

describe('every request', () => {
  it('EC-026, AC-1: goes to the project and carries the token', () => {
    const { apps, database } = setUp();
    apps.token = 'another-token';
    apps.answer([{ readTime: TIME }]);
    apps.answer([{ missing: `${ROOT}/a/b` }]);
    apps.answer({ writeResults: [{ updateTime: TIME }] });
    database.find({ ...waiting, collection: 'campaigns' });
    database.read(['a/b']);
    database.save([change]);
    expect(apps.requests.map(({ url }) => url)).toEqual([
      `${URL_START}:runQuery`,
      `${URL_START}:batchGet`,
      `${URL_START}:commit`,
    ]);
    for (const { options } of apps.requests) {
      expect(options).toEqual({
        method: 'post',
        contentType: 'application/json',
        headers: { Authorization: 'Bearer another-token' },
        payload: expect.any(String) as string,
        muteHttpExceptions: true,
      });
    }
  });
});

describe('find', () => {
  it('EC-026: asks for records and reads them', () => {
    const { apps, database, lastBody } = setUp();
    apps.answer([{ document: ana, readTime: TIME }, { readTime: TIME }]);
    expect(database.find(waiting)).toEqual([ANA]);
    expect(apps.requests[0]!.url).toBe(`${URL_START}/campaigns/one:runQuery`);
    expect(lastBody()).toEqual({
      structuredQuery: {
        from: [{ collectionId: 'recipients' }],
        where: {
          fieldFilter: {
            field: { fieldPath: '`status`' },
            op: 'EQUAL',
            value: { stringValue: 'waiting' },
          },
        },
        limit: 50,
      },
    });
  });

  it('EC-028: asks for records from a time on', () => {
    const { apps, database, lastBody } = setUp();
    apps.answer([]);
    const from = new Date('2026-01-05T09:00:00.123Z');
    expect(database.find({ collection: 'unsubscribes', field: 'at', from, limit: 100 })).toEqual(
      [],
    );
    expect(lastBody()).toEqual({
      structuredQuery: {
        from: [{ collectionId: 'unsubscribes' }],
        where: {
          fieldFilter: {
            field: { fieldPath: '`at`' },
            op: 'GREATER_THAN_OR_EQUAL',
            value: { timestampValue: '2026-01-05T09:00:00.123Z' },
          },
        },
        limit: 100,
      },
    });
  });

  const byPath = [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }];

  it('EC-045: asks for all records, page by page', () => {
    const { apps, database, lastBody } = setUp();
    apps.answer([{ document: ana }]);
    expect(database.find({ collection: 'campaigns/one/recipients', limit: 2, after: '' })).toEqual([
      ANA,
    ]);
    const from = [{ collectionId: 'recipients' }];
    expect(lastBody()).toEqual({ structuredQuery: { from, orderBy: byPath, limit: 2 } });
    apps.answer([]);
    database.find({ collection: 'campaigns/one/recipients', limit: 2, after: ANA.path });
    const startAt = { values: [{ referenceValue: ana.name }], before: false };
    expect(lastBody()).toEqual({ structuredQuery: { from, orderBy: byPath, startAt, limit: 2 } });
  });

  it('EC-045: asks for the next records with one value', () => {
    const { apps, database, lastBody } = setUp();
    apps.answer([]);
    database.find({ ...waiting, after: ANA.path });
    expect(lastBody()).toMatchObject({
      structuredQuery: {
        where: { fieldFilter: { op: 'EQUAL', value: { stringValue: 'waiting' } } },
        orderBy: byPath,
        startAt: { values: [{ referenceValue: ana.name }], before: false },
      },
    });
  });

  it('EC-026: finds nothing', () => {
    const { apps, database } = setUp();
    apps.answer([{ readTime: TIME }]);
    expect(database.find(waiting)).toEqual([]);
  });

  it('EC-044: reads every possible byte', () => {
    const { apps, database } = setUp();
    const data = Uint8Array.from({ length: 256 }, (_, index) => index);
    const fields = { data: { bytesValue: Buffer.from(data).toString('base64') } };
    apps.answer([{ document: { ...ana, fields } }]);
    expect(database.find(waiting)).toEqual([{ ...ANA, data: { data } }]);
    apps.answer([{ found: { ...ana, fields } }]);
    expect(database.read([ANA.path])).toEqual([{ ...ANA, data: { data } }]);
  });

  it('EC-044: gives a record with damaged bytes without data', () => {
    const { apps, database } = setUp();
    apps.answer([{ document: { ...ana, fields: { data: { bytesValue: 'A?' } } } }]);
    expect(database.find(waiting)).toEqual([{ ...ANA, data: {} }]);
  });

  it('EC-027: gives a record with an unknown kind of value without data, and all others', () => {
    const { apps, database } = setUp();
    const strange = { ...ana.fields, place: { geoPointValue: { latitude: 1, longitude: 2 } } };
    apps.answer([
      { document: { ...ana, name: `${ROOT}/campaigns/one/recipients/a`, fields: strange } },
      { document: ana },
    ]);
    expect(database.find(waiting)).toEqual([
      { path: 'campaigns/one/recipients/a', updateTime: TIME, data: {} },
      ANA,
    ]);
  });

  it('EC-027: still fails when it cannot tell which record it is', () => {
    const { apps, database } = setUp();
    apps.answer([{ document: { ...ana, updateTime: undefined } }, { document: ana }]);
    expect(() => database.find(waiting)).toThrow(
      expect.objectContaining({ problem: 'damaged-answer' }),
    );
  });

  it('EC-026: cannot leave the project with a strange ID', () => {
    const { apps, database } = setUp();
    database.find({ ...waiting, collection: 'campaigns/a?b/recipients' });
    expect(apps.requests[0]!.url).toBe(`${URL_START}/campaigns/a%3Fb:runQuery`);
  });

  it('EC-026: fails when an error comes after some records', () => {
    const { apps, database } = setUp();
    apps.answer([{ document: ana }, failure(503, 'UNAVAILABLE')]);
    expect(() => database.find(waiting)).toThrow(expect.objectContaining({ problem: 'no-answer' }));
  });
});

describe('read', () => {
  it('EC-026: keeps the order, and tells which records do not exist', () => {
    const { apps, database, lastBody } = setUp();
    apps.answer([
      { missing: `${ROOT}/suppressions/ana`, readTime: TIME },
      { found: { name: `${ROOT}/worker/state`, updateTime: LATER } },
      { found: ana, readTime: TIME },
    ]);
    expect(database.read([ANA.path, 'suppressions/ana', 'worker/state'])).toEqual([
      ANA,
      undefined,
      { path: 'worker/state', updateTime: LATER, data: {} },
    ]);
    expect(lastBody()).toEqual({
      documents: [ana.name, `${ROOT}/suppressions/ana`, `${ROOT}/worker/state`],
    });
  });

  it.each<[string, unknown]>([
    ['an empty answer', ''],
    ['an answer that is cut off', `[{"found": {"name": "${SECRET}`],
    ['a page', `<html>${SECRET}</html>`],
    ['no list', {}],
    ['nothing', 'null'],
    ['an empty entry', [null]],
    ['an answer that forgets the record', []],
    ['another record', [{ missing: `${ROOT}/campaigns/two` }]],
    ['a record of another project', [{ found: { ...ana, name: 'projects/other/x' } }]],
    ['a record without its time', [{ found: { ...ana, updateTime: undefined } }]],
  ])('EC-026: does not take %s for a missing record', (_name, body) => {
    const { apps, database } = setUp();
    apps.answer(body);
    expect(() => database.read([ANA.path])).toThrow(
      expect.objectContaining({
        problem: 'damaged-answer',
        message: 'The answer of Firestore could not be understood.',
      }),
    );
  });

  it.each<[string, object]>([
    ['of an unknown kind', { newValue: 1 }],
    ['without a kind', {}],
  ])('EC-028: does not take a record with a value %s for a missing one', (_name, value) => {
    const { apps, database } = setUp();
    apps.answer([{ found: ana }, { found: { ...ana, fields: { a: value } } }]);
    expect(() => database.read([ANA.path])).toThrow(
      expect.objectContaining({ problem: 'damaged-record' }),
    );
  });

  it.each(FAILURES)('EC-026: reports %s', (_name, code, body, problem) => {
    const { apps, database } = setUp();
    apps.answer(body, code);
    expect(() => database.read([ANA.path])).toThrow(expect.objectContaining({ problem }));
  });

  it.each(UNCLEAR)('EC-026: reports %s', (_name, code, body) => {
    const { apps, database } = setUp();
    apps.answer(body, code);
    expect(() => database.read([ANA.path])).toThrow(
      expect.objectContaining({ problem: 'no-answer' }),
    );
  });

  it('EC-026: reports a connection that fails', () => {
    const { apps, database } = setUp();
    apps.loseAnswer(new Error(SECRET));
    expect(() => database.read([ANA.path])).toThrow(
      expect.objectContaining({
        problem: 'no-answer',
        message: 'Firestore did not answer properly. A later run tries again.',
      }),
    );
  });
});

describe('save', () => {
  it('EC-026, AC-2: saves several records in one step, each with its exact time', () => {
    const { apps, database, lastBody } = setUp();
    apps.answer({ writeResults: [{ updateTime: LATER }, { updateTime: TIME }], commitTime: LATER });
    const result = database.save([
      { ...change, data: { status: 'sending', 'a`b\\c': 1 } },
      { path: 'worker/state', updateTime: undefined, data: { counts: { sent: 1 } } },
    ]);
    expect(result).toEqual({ status: 'saved', updateTimes: [LATER, TIME] });
    expect(apps.requests).toHaveLength(1);
    expect(lastBody()).toEqual({
      writes: [
        {
          update: {
            name: ana.name,
            fields: { status: { stringValue: 'sending' }, 'a`b\\c': { integerValue: '1' } },
          },
          updateMask: { fieldPaths: ['`status`', '`a\\`b\\\\c`'] },
          currentDocument: { updateTime: TIME },
        },
        {
          update: {
            name: `${ROOT}/worker/state`,
            fields: { counts: { mapValue: { fields: { sent: { integerValue: '1' } } } } },
          },
          updateMask: { fieldPaths: ['`counts`'] },
          currentDocument: { exists: false },
        },
      ],
    });
  });

  it('EC-030: deletes records in the same step, and returns only the times of the changes', () => {
    const { apps, database, lastBody } = setUp();
    apps.answer({ writeResults: [{ updateTime: LATER }, {}, {}], commitTime: LATER });
    expect(database.save([change], ['a/1', 'a/2'])).toEqual({
      status: 'saved',
      updateTimes: [LATER],
    });
    const { writes } = lastBody() as { writes: unknown[] };
    expect(writes).toHaveLength(3);
    expect(writes[0]).toMatchObject({ currentDocument: { updateTime: TIME } });
    expect(writes.slice(1)).toEqual([{ delete: `${ROOT}/a/1` }, { delete: `${ROOT}/a/2` }]);
    // One result is missing, so nobody knows what was done.
    apps.answer({ writeResults: [{ updateTime: LATER }, {}] });
    expect(() => database.save([change], ['a/1', 'a/2'])).toThrow(
      expect.objectContaining({ problem: 'maybe-saved' }),
    );
  });

  it.each([
    [400, 'FAILED_PRECONDITION'],
    [409, 'ALREADY_EXISTS'],
    [404, 'NOT_FOUND'],
    [409, 'ABORTED'],
  ])('EC-026, AC-2: %i %s means changed meanwhile', (code, status) => {
    const { apps, database } = setUp();
    apps.answer(failure(code, status), code);
    expect(database.save([change])).toEqual({ status: 'changed' });
  });

  it.each(FAILURES)('EC-026, AC-2: %s is another problem', (_name, code, body, problem) => {
    const { apps, database } = setUp();
    apps.answer(body, code);
    expect(() => database.save([change])).toThrow(expect.objectContaining({ problem }));
  });

  it.each<[string, number, unknown]>([
    ...UNCLEAR,
    ['an empty answer', 200, ''],
    ['nothing', 200, 'null'],
    ['no results', 200, {}],
    ['too few results', 200, { writeResults: [] }],
    ['a result without a time', 200, { writeResults: [{}] }],
    ['an empty result', 200, { writeResults: [null] }],
  ])('EC-026: after %s, the change may be saved', (_name, code, body) => {
    const { apps, database } = setUp();
    apps.answer(body, code);
    expect(() => database.save([change])).toThrow(
      expect.objectContaining({ problem: 'maybe-saved' }),
    );
  });

  it('EC-026: after a lost answer, the change may be saved', () => {
    const { apps, database } = setUp();
    apps.loseAnswer(new Error(SECRET));
    expect(() => database.save([change])).toThrow(
      expect.objectContaining({
        problem: 'maybe-saved',
        message: 'The answer to a save was lost. The change may be saved or not.',
      }),
    );
    expect(apps.requests).toHaveLength(1);
  });
});
