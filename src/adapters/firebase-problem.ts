import { FirebaseError } from 'firebase/app';

export type Problem = 'free-limit' | 'no-connection' | 'no-permission' | 'unknown';

const PROBLEMS: Partial<Record<string, Problem>> = {
  'resource-exhausted': 'free-limit',
  'auth/quota-exceeded': 'free-limit',
  unavailable: 'no-connection',
  'auth/network-request-failed': 'no-connection',
  'permission-denied': 'no-permission',
  unauthenticated: 'no-permission',
  'auth/user-disabled': 'no-permission',
};

/** Tells what went wrong without passing on the error's own text, which can hold customer details. */
export function problemOf(error: unknown): Problem {
  return (error instanceof FirebaseError && PROBLEMS[error.code]) || 'unknown';
}
