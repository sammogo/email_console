import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { loadWorker } from '../../harness/lib/worker-simulator.ts';
import { FakeAppsScript } from '../../src/adapters/fakes/fake-apps-script.ts';
import { EMULATOR_TOKEN, fetchFromEmulator } from '../rules/apps-script-emulator.ts';
import { PROJECT_ID } from '../support/emulators.ts';
import { expect, test } from './support/test.ts';

const BUILT = 'dist/worker/Code.js';

/** Builds the job now. An old file is removed first, so a failed build cannot go unnoticed. */
const buildJob = () => {
  rmSync(BUILT, { force: true });
  execFileSync(process.execPath, ['harness/bin/build-worker.ts']);
  return readFileSync(BUILT, 'utf8');
};

test('EC-026: AC-7 the built job ends without an error and sends nothing when the queue is empty', () => {
  const apps = new FakeAppsScript();
  apps.token = EMULATOR_TOKEN;
  apps.properties = { ...apps.properties, PROJECT_ID };
  const answers: { url: string; code: number; found: unknown[] }[] = [];
  apps.UrlFetchApp.fetch = (url, options) => {
    const response = fetchFromEmulator(url, options);
    const entries = JSON.parse(response.getContentText()) as { document?: unknown }[];
    const found = entries.filter(({ document }) => document);
    answers.push({ url, code: response.getResponseCode(), found });
    return response;
  };
  const { UrlFetchApp, ScriptApp, LockService, PropertiesService, MailApp } = apps;
  const services = { UrlFetchApp, ScriptApp, LockService, PropertiesService, MailApp };

  expect(loadWorker(buildJob(), services).runQueue()).toEqual({ sent: 0 });

  // The local Firestore really answered, and it found no campaign.
  expect(answers).toEqual([
    {
      url: `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents:runQuery`,
      code: 200,
      found: [],
    },
  ]);
  expect(apps.emails).toEqual([]);
  expect(apps.isLocked).toBe(false);
});

test('EC-026: AC-7 the built job contains nothing that Apps Script does not have', () => {
  const code = buildJob();
  // `UrlFetchApp.fetch()` is allowed, and `fetch()` alone is not.
  const missing =
    /\b(?:async|await|Promise|setTimeout|setInterval|queueMicrotask|XMLHttpRequest|URL|URLSearchParams|TextEncoder|TextDecoder|crypto|require|process|window|localStorage)\b|(?<![.\w])fetch\b|firebase\/|@firebase/g;
  expect(code.match(missing)).toBeNull();
  expect(code).toMatch(/^function runQueue\(\) \{/m);
});
