/** Lets the cloud job use the local Firestore, although it was made for Google Apps Script. */
import { execFileSync } from 'node:child_process';
import type { FetchOptions, FetchResponse } from '../../src/adapters/apps-script/globals.ts';
import { FIRESTORE } from '../support/emulators.ts';

const GOOGLE = 'https://firestore.googleapis.com/';
const LOCAL = `http://${FIRESTORE.host}:${FIRESTORE.port}/`;

/** The emulator lets this token pass all rules, as Google does with the real job. */
export const EMULATOR_TOKEN = 'owner';

/** Apps Script waits for each answer, and Node can only do that with a second program. */
const PROGRAM = `
  let input = '';
  for await (const part of process.stdin) input += part;
  const { url, ...options } = JSON.parse(input);
  const response = await fetch(url, options);
  console.log(JSON.stringify({ code: response.status, text: await response.text() }));
`;

/** Stands in for `UrlFetchApp.fetch`. It refuses every address except that of Firestore. */
export function fetchFromEmulator(url: string, options: FetchOptions): FetchResponse {
  if (!url.startsWith(GOOGLE)) throw new Error('The job may only use Firestore.');
  const input = JSON.stringify({
    url: LOCAL + url.slice(GOOGLE.length),
    method: options.method.toUpperCase(),
    headers: { ...options.headers, 'Content-Type': options.contentType },
    body: options.payload,
  });
  const output = execFileSync(process.execPath, ['--input-type=module', '--eval', PROGRAM], {
    input,
    encoding: 'utf8',
  });
  const { code, text } = JSON.parse(output) as { code: number; text: string };
  return { getResponseCode: () => code, getContentText: () => text };
}
