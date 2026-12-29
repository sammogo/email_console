import { build } from 'esbuild';
import { describe, expect, it } from 'vitest';
import { loadWorker } from '../../harness/lib/worker-simulator.ts';
import { FakeAppsScript } from '../adapters/fakes/fake-apps-script.ts';
import { buildEmail } from '../modules/sending/build-email.ts';
import { EMPTY_TEMPLATE } from '../modules/templates/templates.ts';
import manifest from './appsscript.json';
import { runQueue } from './main.ts';

const SECRET = 'Ana Example, ana@example.com, made-up-token';

describe('runQueue', () => {
  it('EC-026, AC-1: looks for running campaigns in the project, and sends nothing yet', () => {
    const apps = new FakeAppsScript();
    expect(runQueue(apps)).toEqual({ sent: 0 });
    expect(apps.requests).toHaveLength(1);
    const { url, options } = apps.requests[0]!;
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
      expect(apps.requests).toHaveLength(busy ? 0 : 1);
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
    expect(locks).toEqual([true]);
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
      customer: { email: 'ana@example.com', firstName: '', lastName: '', linkCode: 'code1' },
      details: { name: 'Shop', address: '1 Main Street', email: 'shop@example.com', phone: '' },
      siteAddress: 'https://shop.example.com',
    };
    const built = loadWorker(outputFiles[0]!.text, { parts }).runQueue() as string;
    expect(JSON.parse(built)).toEqual(buildEmail(parts));
    expect(built).toContain('"status":"built"');
  });
});
