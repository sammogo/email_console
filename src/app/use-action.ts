import { useRef, useState } from 'react';

export interface Action {
  run: () => Promise<void>;
  busy: boolean;
  /** The last failure, or undefined. Show it with ErrorMessage. */
  error: unknown;
  /** Call this when something else is done, so that an old message does not seem to belong to it. */
  forgetError: () => void;
}

/** Runs something when a button is pressed, such as saving. Presses while it runs do nothing. */
export function useAction(action: () => Promise<void>): Action {
  // State changes only at the next render, which is too late for a quick second press.
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();

  const run = async () => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError(undefined);
    try {
      await action();
    } catch (failure) {
      setError(failure);
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  return { run, busy, error, forgetError: () => setError(undefined) };
}
