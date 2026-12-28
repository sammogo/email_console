import { useState } from 'react';
import type { Access } from '../modules/access/access.ts';
import { ErrorMessage } from './parts.tsx';

export function SignInPage({ access }: { access: Access }) {
  const [error, setError] = useState<unknown>();
  // A second press must work, because it opens the Google window again when it was lost.
  const attempt = (signingIn: Promise<void>) => {
    setError(undefined);
    signingIn.catch(setError);
  };

  return (
    <>
      {import.meta.env.DEV ? (
        <LocalSignIn signIn={(address) => attempt(access.signIn(address))} />
      ) : (
        <button type="button" onClick={() => attempt(access.signIn())}>
          Sign in with Google
        </button>
      )}
      {error !== undefined && (
        <ErrorMessage
          error={error}
          unknown="Signing in did not work. Check your internet connection, allow pop-ups for this page and try again."
        />
      )}
    </>
  );
}

/** Replaces the Google window during development. The hosted build does not contain it. */
function LocalSignIn({ signIn }: { signIn: (address: string) => void }) {
  const [address, setAddress] = useState('');
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        signIn(address);
      }}
    >
      <p>Local test site. Only owner@example.com has access.</p>
      <label>
        Email address{' '}
        <input
          type="email"
          required
          value={address}
          onChange={(event) => setAddress(event.target.value)}
        />
      </label>{' '}
      <button type="submit">Sign in for testing</button>
    </form>
  );
}
