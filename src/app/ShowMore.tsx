import { useRef } from 'react';
import { flushSync } from 'react-dom';
import { ErrorMessage } from './parts.tsx';
import { useAction } from './use-action.ts';

interface Props<T> {
  loadPage: () => Promise<T>;
  onMore: (page: T) => void;
}

/** A message can be between the list and its button. */
function listBefore(button: Element): Element | null {
  let before = button.previousElementSibling;
  while (before && before.tagName !== 'UL') before = before.previousElementSibling;
  return before;
}

/** The button below a list that has another page. Both must be in the same element. */
export function ShowMore<T>({ loadPage, onMore }: Props<T>) {
  const button = useRef<HTMLButtonElement>(null);
  const { run, busy, error } = useAction(async () => {
    const more = await loadPage();
    // Nothing, when she has gone on to something else.
    const pressed = document.activeElement === button.current ? button.current : null;
    const list = pressed && listBefore(pressed);
    const shown = list?.childElementCount ?? 0;
    flushSync(() => onMore(more));
    if (button.current || !list) return;
    // After the last page the button is gone, so the focus goes to the first new entry. That page
    // can have none.
    const place = (list.children[shown] ?? list) as HTMLElement;
    place.tabIndex = -1;
    place.focus();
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
