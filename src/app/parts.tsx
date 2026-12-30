/** Small parts that every screen uses. */
import { useEffect, type ReactNode } from 'react';
import { problemOf, type Problem } from '../adapters/firebase-problem.ts';
import { pageTitle } from '../shared/page-title.ts';

const MESSAGES: Record<Problem, string> = {
  'free-limit': "Today's free limit is used up. Please try again tomorrow. Nothing was charged.",
  'no-connection':
    'The Email Console could not be reached. Check your internet connection and try again.',
  'no-permission':
    'This account is not allowed to do this. Reload the page to check its access, or sign in with another account.',
  unknown: 'Something went wrong. Reload the page and try again.',
};

/** The heading of a screen, which also names the browser tab. Without a name it shows the app's. */
export function PageHeading({ name }: { name?: string }) {
  useEffect(() => {
    document.title = pageTitle(name);
  }, [name]);
  // The panel gives it the focus when the pressed link is gone.
  return <h1 tabIndex={-1}>{name ?? pageTitle()}</h1>;
}

/** The page around everything that is shown before the panel opens. */
export function FrontPage({ children }: { children: ReactNode }) {
  return (
    <main>
      <PageHeading />
      {children}
    </main>
  );
}

export function Loading() {
  return <p role="status">Loading…</p>;
}

/**
 * Explains an error in plain words. It never shows or logs the error itself, because that can
 * contain customer details. `unknown` replaces the sentence for an unknown cause.
 */
export function ErrorMessage({ error, unknown }: { error: unknown; unknown?: string }) {
  const problem = problemOf(error);
  return (
    <p role="alert" className="error">
      {problem === 'unknown' && unknown ? unknown : MESSAGES[problem]}
    </p>
  );
}

/** Shown in place of a list or screen without content. It can also hold a button or link. */
export function EmptyState({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}
