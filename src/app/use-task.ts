import { useEffect, useState } from 'react';

export type Outcome<T> =
  { status: 'loading' } | { status: 'failed' } | { status: 'done'; value: T };

/** Runs a task when the screen opens, and again after retry(). Pass the same function each time. */
export function useTask<T>(task: () => Promise<T>): { outcome: Outcome<T>; retry: () => void } {
  const [outcome, setOutcome] = useState<Outcome<T>>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    const finish = (result: Outcome<T>) => {
      if (current) setOutcome(result);
    };
    task().then(
      (value) => finish({ status: 'done', value }),
      () => finish({ status: 'failed' }),
    );
    return () => {
      current = false;
    };
  }, [task, attempt]);

  const retry = () => {
    setOutcome({ status: 'loading' });
    setAttempt(attempt + 1);
  };
  return { outcome, retry };
}
