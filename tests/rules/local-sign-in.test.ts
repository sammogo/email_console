import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { connect } from '../../src/adapters/connect.ts';
import { FIRESTORE, PROJECT_ID, resetEmulators } from '../support/emulators.ts';

let environment: RulesTestEnvironment;

beforeAll(async () => {
  environment = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { ...FIRESTORE, rules: readFileSync('firestore.rules', 'utf8') },
  });
  await resetEmulators();
});
afterAll(() => environment.cleanup());

it('AC-7: a browser may add the local owner to the emulator', async () => {
  const response = await fetch(
    `http://${FIRESTORE.host}:${FIRESTORE.port}/v1/projects/${PROJECT_ID}/databases/(default)/documents/allowedUsers/owner@example.com`,
    {
      method: 'OPTIONS',
      headers: {
        Origin: 'http://127.0.0.1:4173',
        'Access-Control-Request-Method': 'PATCH',
        'Access-Control-Request-Headers': 'authorization',
      },
    },
  );
  expect(response.status).toBe(200);
  expect(response.headers.get('access-control-allow-origin')).toBe('http://127.0.0.1:4173');
  expect(response.headers.get('access-control-allow-methods')).toContain('PATCH');
  expect(response.headers.get('access-control-allow-headers')).toContain('authorization');
});

it('AC-7: signs in to the real emulators, where only the local owner is approved', async () => {
  const { access } = await connect('http://127.0.0.1:4173');
  const accounts: (string | null)[] = [];
  access.onAccount((address) => accounts.push(address));

  await access.signIn('stranger@example.com');
  expect(await access.isApproved('stranger@example.com')).toBe(false);
  await access.signOut();

  await access.signIn('Owner@Example.com');
  expect(await access.isApproved('owner@example.com')).toBe(true);
  await access.signOut();

  expect(await access.isApproved('owner@example.com')).toBe(false);
  expect(accounts).toEqual([null, 'stranger@example.com', null, 'owner@example.com', null]);
});
