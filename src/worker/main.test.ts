import { createHash } from 'node:crypto';
import { build } from 'esbuild';
import { describe, expect, it } from 'vitest';
import { loadWorker } from '../../harness/lib/worker-simulator.ts';
import { toRestFields } from '../adapters/apps-script/firestore-values.ts';
import { FakeAppsScript } from '../adapters/fakes/fake-apps-script.ts';
import { FakeClock } from '../adapters/fakes/fake-clock.ts';
import { buildEmail } from '../modules/sending/build-email.ts';
import { EMPTY_TEMPLATE } from '../modules/templates/templates.ts';
import manifest from './appsscript.json';
import { runQueue } from './main.ts';

const SECRET = 'Ana Example, ana@example.com, made-up-token';

describe('runQueue', () => {
  it('EC-026, AC-1: looks for running campaigns in the project, and sends nothing without one', () => {
    const apps = new FakeAppsScript();
    expect(runQueue(apps)).toEqual({ sent: 0 });
    // The second reads whom an earlier run left behind (EC-032), the third looks for deleted customers
    // (EC-045), the fifth for test emails (EC-030), and the last two report the account (EC-043).
    expect(apps.requests).toHaveLength(7);
    // EC-028: first the open requests to unsubscribe.
    expect(JSON.parse(apps.requests[0]!.options.payload)).toEqual({
      structuredQuery: {
        from: [{ collectionId: 'unsubscribes' }],
        where: {
          fieldFilter: {
            field: { fieldPath: '`applied`' },
            op: 'EQUAL',
            value: { booleanValue: false },
          },
        },
        limit: 50,
      },
    });
    const { url, options } = apps.requests[3]!;
    expect(url).toBe(
      'https://firestore.googleapis.com/v1/projects/demo-example-shop/databases/(default)/documents:runQuery',
    );
    expect(options.headers).toEqual({ Authorization: 'Bearer made-up-token' });
    expect(JSON.parse(options.payload)).toEqual({
      structuredQuery: {
        from: [{ collectionId: 'campaigns' }],
        where: {
          fieldFilter: {
            field: { fieldPath: '`status`' },
            op: 'EQUAL',
            value: { stringValue: 'running' },
          },
        },
        limit: 100,
      },
    });
    expect(apps.emails).toEqual([]);
    expect(apps.isLocked).toBe(false);
  });

  it('EC-027, AC-1: sends a waiting email with the settings and the time of the job', () => {
    const apps = new FakeAppsScript();
    const clock = new FakeClock();
    const updateTime = '2026-01-05T08:00:00.123456Z';
    const documents = 'projects/demo-example-shop/databases/(default)/documents';
    const root = `${documents}/campaigns/one`;
    const campaign = toRestFields({
      status: 'running',
      confirmedAt: clock.now(),
      template: { ...EMPTY_TEMPLATE, subject: 'Hello', text: 'Hi {{firstName}}' },
      details: { name: 'Shop', address: '1 Main Street', email: 'shop@example.com', phone: '' },
      counts: { total: 1, sent: 0, failed: 0, uncertain: 0, skipped: 0 },
      pictureCount: 0,
    });
    const names = { firstName: 'Ana', lastName: '' };
    const ana = { ...names, email: 'ana@example.com', linkCode: 'code1', attempts: 0 };
    const state = `${documents}/worker/state`;
    apps.answer([]);
    // EC-032: no earlier run left anybody behind.
    apps.answer([{ found: { name: state, updateTime, fields: toRestFields({ sentAt: [] }) } }]);
    // EC-045: no customer was deleted.
    apps.answer([]);
    apps.answer([{ document: { name: root, updateTime, fields: campaign } }]);
    apps.answer([]);
    // EC-030: no test email.
    apps.answer([]);
    const choice = `${documents}/settings/sender`;
    // EC-043: the ID that the panel saves for the address of this copy.
    const senderId = createHash('sha256').update('shop@example.com').digest('hex');
    const chosen = { found: { name: choice, updateTime, fields: toRestFields({ senderId }) } };
    apps.answer([
      { found: { name: state, updateTime, fields: toRestFields({ sentAt: [] }) } },
      { missing: `${documents}/settings/sending` },
      chosen,
    ]);
    // EC-031: this account has no report yet.
    apps.answer([{ missing: `${documents}/senders/${senderId}` }]);
    const name = `${root}/recipients/ana`;
    apps.answer([{ document: { name, updateTime, fields: toRestFields(ana) } }]);
    // EC-028: no request is open.
    apps.answer([]);
    const fields = toRestFields({ linkCode: 'code1' });
    apps.answer([
      { found: { name: `${documents}/customers/ana`, updateTime, fields } },
      { missing: `${documents}/suppressions/ana` },
      { missing: `${documents}/unsubscribes/code1` },
      { found: { name: root, updateTime, fields: campaign } },
      chosen,
    ]);
    apps.answer({ writeResults: [{ updateTime }, { updateTime }] });
    // EC-032: the campaign is still running.
    apps.answer([{ found: { name: root, updateTime, fields: campaign } }]);
    apps.answer({ writeResults: [{ updateTime }, { updateTime }] });
    expect(runQueue(apps, clock)).toEqual({ sent: 1 });
    expect(apps.emails).toMatchObject([{ to: 'ana@example.com', name: 'Shop', subject: 'Hello' }]);
    expect(apps.emails[0]!.body).toContain('https://shop.example.com/unsubscribe#code1');
    // 5 searches for work, who was left behind, the limit, the own report, who waits, new requests, the
    // check, "sending", the campaign again, the result, and the report.
    expect(apps.requests).toHaveLength(15);
    const saved = JSON.parse(apps.requests[11]!.options.payload) as { writes: unknown[] };
    expect(saved.writes).toMatchObject([
      {
        update: {
          name,
          fields: toRestFields({
            ...{ status: 'sending', attempts: 1, sendingAt: clock.now() },
            senderId,
          }),
        },
        currentDocument: { updateTime },
      },
      // EC-029: her place in the daily limit is saved in the same step.
      { update: { name: state }, currentDocument: { updateTime } },
    ]);
    expect(apps.isLocked).toBe(false);
  });

  it('EC-043, AC-1: reports its own address, the time and the emails left, and no token', () => {
    const apps = new FakeAppsScript();
    apps.ownAddress = 'Shop@Example.com';
    apps.emailsLeft = 42;
    const clock = new FakeClock();
    expect(runQueue(apps, clock)).toEqual({ sent: 0 });
    const id = createHash('sha256').update('shop@example.com').digest('hex');
    const name = `projects/demo-example-shop/databases/(default)/documents/senders/${id}`;
    const { url, options } = apps.requests.at(-1)!;
    expect(url).toMatch(/:commit$/);
    expect(JSON.parse(options.payload)).toEqual({
      writes: [
        {
          update: {
            name,
            fields: {
              email: { stringValue: 'shop@example.com' },
              lastRunAt: { timestampValue: '2026-01-05T09:00:00.000Z' },
              emailsLeft: { integerValue: '42' },
            },
          },
          updateMask: { fieldPaths: ['`email`', '`lastRunAt`', '`emailsLeft`'] },
          currentDocument: { exists: false },
        },
      ],
    });
    expect(apps.requests.map((one) => one.options.payload).join()).not.toContain(apps.token);
  });

  it('EC-043, AC-2: says that it cannot read its own address, after looking for requests', () => {
    const apps = new FakeAppsScript();
    apps.ownAddress = '';
    expect(() => runQueue(apps)).toThrow(
      'This copy of the job could not read the address of its Gmail account, so it sends nothing.',
    );
    expect(apps.requests[0]!.options.payload).toContain('"unsubscribes"');
    expect(apps.requests[2]!.options.payload).toContain('"erasures"');
    expect(apps.requests).toHaveLength(5);
    expect(apps.isLocked).toBe(false);
  });

  it('EC-026, AC-3: does nothing while another run is busy', () => {
    const apps = new FakeAppsScript();
    apps.isLockedElsewhere = true;
    // Not even the settings are read.
    apps.properties = {};
    expect(runQueue(apps)).toEqual({ sent: 0 });
    expect(apps.requests).toEqual([]);
    expect(apps.emails).toEqual([]);
  });

  it.each([true, false])(
    'EC-026, AC-3: does not wait for the lock, and releases only its own (busy: %s)',
    (busy) => {
      const apps = new FakeAppsScript();
      const calls: string[] = [];
      apps.LockService.getScriptLock = () => ({
        tryLock: (milliseconds?: number) => {
          calls.push(`try for ${milliseconds} ms`);
          return !busy;
        },
        releaseLock: () => {
          calls.push('release');
        },
      });
      expect(runQueue(apps)).toEqual({ sent: 0 });
      expect(calls).toEqual(busy ? ['try for 0 ms'] : ['try for 0 ms', 'release']);
      expect(apps.requests).toHaveLength(busy ? 0 : 7);
    },
  );

  it.each<{ value: unknown }>([
    { value: { message: SECRET } },
    { value: SECRET },
    { value: null },
    { value: undefined },
  ])('EC-026, AC-6: repeats nothing of a thrown value that is no error (%#)', ({ value }) => {
    const apps = new FakeAppsScript();
    apps.PropertiesService.getScriptProperties = () => {
      throw value;
    };
    let thrown: unknown;
    try {
      runQueue(apps);
    } catch (error) {
      thrown = error;
    }
    expect(String(thrown)).toBe('Error: The job stopped because of an unexpected problem.');
    expect((thrown as Error).stack).not.toMatch(/Ana Example|ana@example|made-up-token/);
    expect(Object.getOwnPropertyNames(thrown)).not.toContain('cause');
    expect(apps.isLocked).toBe(false);
  });

  it('EC-026: holds the lock while it works, and releases it after a crash', () => {
    const apps = new FakeAppsScript();
    const locks: boolean[] = [];
    apps.ScriptApp.getOAuthToken = () => {
      locks.push(apps.isLocked);
      throw new Error(SECRET);
    };
    expect(() => runQueue(apps)).toThrow('The job stopped because of an unexpected problem.');
    // EC-043: the second one is for the report, which also comes after a crash.
    expect(locks).toEqual([true, true]);
    expect(apps.isLocked).toBe(false);
  });

  it.each(['PROJECT_ID', 'SITE_URL'])('EC-026, AC-4: names the missing property %s', (name) => {
    const apps = new FakeAppsScript();
    delete apps.properties[name];
    expect(() => runQueue(apps)).toThrow(`The script property ${name} is missing.`);
    expect(apps.requests).toEqual([]);
    expect(apps.isLocked).toBe(false);
  });

  it.each<[string, (apps: FakeAppsScript) => void]>([
    ['a failed connection', (apps) => apps.loseAnswer(new Error(SECRET))],
    ['an error of Firestore', (apps) => apps.answer({ error: { code: 500, message: SECRET } })],
    ['a damaged answer', (apps) => apps.answer(SECRET)],
    [
      'an unexpected error',
      (apps) => {
        apps.ScriptApp.getOAuthToken = () => {
          throw new Error(SECRET);
        };
      },
    ],
  ])('EC-026, AC-6: %s puts nothing private in the log', (_name, prepare) => {
    const apps = new FakeAppsScript();
    prepare(apps);
    let thrown: unknown;
    try {
      runQueue(apps);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(Error);
    const { message, stack, cause } = thrown as Error;
    expect(message).toMatch(/^(Firestore did|The answer of|The job stopped)/);
    expect(`${message} ${stack}`).not.toMatch(/Ana Example|ana@example|made-up-token/);
    expect(cause).toBeUndefined();
  });
});

describe('the built job', () => {
  it('EC-026: asks for exactly the permissions that were proven', () => {
    expect(manifest).toEqual({
      timeZone: 'Etc/UTC',
      runtimeVersion: 'V8',
      exceptionLogging: 'STACKDRIVER',
      oauthScopes: [
        'https://www.googleapis.com/auth/datastore',
        'https://www.googleapis.com/auth/script.external_request',
        'https://www.googleapis.com/auth/script.send_mail',
        'https://www.googleapis.com/auth/userinfo.email',
      ],
    });
  });

  it('EC-026: can build an email with only the features of Apps Script', async () => {
    // The same settings as in harness/bin/build-worker.ts.
    const { outputFiles } = await build({
      stdin: {
        contents: `export { buildEmail } from './src/modules/sending/build-email.ts';`,
        resolveDir: '.',
      },
      write: false,
      bundle: true,
      format: 'iife',
      globalName: 'Worker_',
      target: 'es2019',
      footer: { js: 'function runQueue() { return JSON.stringify(Worker_.buildEmail(parts)); }' },
    });
    const parts = {
      template: {
        ...EMPTY_TEMPLATE,
        subject: 'Hello, {{firstName}}!',
        text: 'Hi {{firstName}}, see https://shop.example.com/élan(1).',
      },
      pictures: [],
      customer: { email: 'ana@example.com', firstName: '', lastName: '', linkCode: 'code1' },
      details: { name: 'Shop', address: '1 Main Street', email: 'shop@example.com', phone: '' },
      siteAddress: 'https://shop.example.com',
    };
    const built = loadWorker(outputFiles[0]!.text, { parts }).runQueue() as string;
    expect(JSON.parse(built)).toEqual(buildEmail(parts));
    expect(built).toContain('"status":"built"');
  });
});
