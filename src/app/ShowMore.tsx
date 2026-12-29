import { useRef } from 'react';
import { flushSync } from 'react-dom';
import { ErrorMessage } from './parts.tsx';
import { useAction } from './use-action.ts';

interface Props<T> {
  loadPage: () => Promise<T[]>;
  onMore: (customers: T[]) => void;
}

/** The button directly below a list of customers that has another page. */
export function ShowMore<T>({ loadPage, onMore }: Props<T>) {
  const button = useRef<HTMLButtonElement>(null);
  const { run, busy, error } = useAction(async () => {
    const more = await loadPage();
    // Nothing, when she has gone on to something else.
    const pressed = document.activeElement === button.current ? button.current : null;
    const list = pressed?.previousElementSibling;
    const shown = list?.childElementCount ?? 0;
    flushSync(() => onMore(more));
    if (button.current) return;
    // After the last page the button is gone, so the focus goes to the first new customer.
    const firstNew = list?.children[shown];
    firstNew?.setAttribute('tabindex', '-1');
    (firstNew as HTMLElement | undefined)?.focus();
  });
  return (
    <>
      {error !== undefined && <ErrorMessage error={error} />}
      <button ref={button} type="button" aria-disabled={busy} onClick={() => void run()}>
        Show more
      </button>
    </>
  );
}
