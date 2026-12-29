import { FirebaseError, type FirebaseOptions } from 'firebase/app';

/** Firebase Hosting serves the settings, so they are not stored in the public repository. */
export async function hostedSettings(): Promise<FirebaseOptions> {
  const response = await fetch('/__/firebase/init.json').catch(() => {
    throw new FirebaseError('unavailable', 'No connection.');
  });
  if (!response.ok) throw new Error(`Could not load the Firebase settings: ${response.status}`);
  return (await response.json()) as FirebaseOptions;
}
