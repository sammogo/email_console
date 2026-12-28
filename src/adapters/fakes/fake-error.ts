import { FirebaseError } from 'firebase/app';

/** An error as Firebase reports it, such as `fakeError('unavailable')` without a connection. */
export function fakeError(code: string, message = 'Details from Firebase.'): Error {
  return new FirebaseError(code, message);
}
