import { FirebaseError } from 'firebase/app';
import { expect, it } from 'vitest';
import { problemOf } from './firebase-problem.ts';

it.each([
  ['resource-exhausted', 'free-limit'],
  ['auth/quota-exceeded', 'free-limit'],
  ['unavailable', 'no-connection'],
  ['auth/network-request-failed', 'no-connection'],
  ['permission-denied', 'no-permission'],
  ['unauthenticated', 'no-permission'],
  ['auth/user-disabled', 'no-permission'],
  ['internal', 'unknown'],
])('AC-4, AC-5: the Firebase error "%s" means %s', (code, problem) => {
  expect(problemOf(new FirebaseError(code, 'Details.'))).toBe(problem);
});

it.each([new Error('unavailable'), 'unavailable', undefined])(
  'AC-5: any other error is unknown (%s)',
  (error) => {
    expect(problemOf(error)).toBe('unknown');
  },
);
