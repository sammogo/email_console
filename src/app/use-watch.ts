import { useEffect, useState } from 'react';
import type { StopWatching, Watcher } from '../shared/watcher.ts';
import type { Unfinished } from './use-task.ts';

/** `isLive` is false while the connection is lost, so the value can be out of date. */
export type Watched<T> = Unfinished | { status: 'done'; value: T; isLive: boolean };

/**
 * Follows a value while the screen is open, and stops when it closes. Pass the same function each
 * time. For another value, give the component another key, so that the old value is not shown.
 */
export function useWatch<T>(watch: (watcher: Watcher<T>) => StopWatching): {
  outcome: Watched<T>;
  retry: () => void;
} {
  const [outcome, setOutcome] = useState<Watched<T>>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(
    () =>
      watch({
        onValue: (value, isLive) => setOutcome({ status: 'done', value, isLive }),
        onError: (error) => setOutcome({ status: 'failed', error }),
      }),
    [watch, attempt],
  );

  const retry = () => {
    setOutcome({ status: 'loading' });
    setAttempt(attempt + 1);
  };
  return { outcome, retry };
}
