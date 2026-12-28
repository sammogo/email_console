import { useState } from 'react';
import type { Access } from '../modules/access/access.ts';

export function SignInPage({ access }: { access: Access }) {
  const [failed, setFailed] = useState(false);
  const attempt = (signingIn: Promise<void>) => {
    setFailed(false);
    signingIn.catch(() => setFailed(true));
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
      {failed && (
        <p role="alert">
          Signing in did not work. Check your internet connection, allow pop-ups for this page and
          try again.
        </p>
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
