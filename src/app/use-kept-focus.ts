import { useEffect } from 'react';

/** By then, a screen that chooses a better place itself has done so. */
const WAIT = 100;

/** What was directly in front of a removed element, or else what it was in. */
function placeOf(removed: Node, changes: MutationRecord[]): Node {
  let place = removed;
  for (const { removedNodes, previousSibling, target } of changes) {
    // The place itself can also be gone after a later change.
    const isRemovedHere = [...removedNodes].some((node) => node.contains(place));
    if (place.isConnected || !isRemovedHere) continue;
    let before = previousSibling;
    while (before && !(before instanceof HTMLElement)) before = before.previousSibling;
    place = before ?? target;
  }
  return place;
}

/**
 * Gives the focus to this element, or to the nearest one before or around it that can have it. When
 * there is none in the main part of the page, the heading gets it.
 */
function focusNear(place: Node): void {
  const main = document.querySelector('main');
  let near = place as HTMLElement;
  while (near !== main && main?.contains(near)) {
    if (near.tabIndex < 0) near.tabIndex = -1;
    near.focus();
    if (document.activeElement === near) return;
    near = (near.previousElementSibling ?? near.parentElement) as HTMLElement;
  }
  main?.querySelector('h1')?.focus();
}

/**
 * A pressed button that disappears takes the keyboard focus with it. This moves the focus to what
 * was in front of the button, on every screen. It does nothing when the focus is already somewhere
 * else, or when the owner had left the button before.
 */
export function useKeptFocus(): void {
  useEffect(() => {
    /** What has the focus, or where the focus should go after that was removed. */
    let current: Node | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const onFocus = (event: FocusEvent) => {
      current = event.target as Node;
    };
    const onBlur = ({ target }: FocusEvent) => {
      // Browsers also send this while they remove an element, so look when that is done. It is still
      // the active element when she only went to another window.
      queueMicrotask(() => {
        const isLeft = (target as Node).isConnected && document.activeElement !== target;
        if (current === target && isLeft) current = undefined;
      });
    };
    const observer = new MutationObserver((changes) => {
      if (!current || current.isConnected) return;
      current = placeOf(current, changes);
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (current && document.activeElement === document.body) focusNear(current);
      }, WAIT);
    });

    document.addEventListener('focusin', onFocus);
    document.addEventListener('focusout', onBlur);
    observer.observe(document.body, { childList: true, subtree: true });
    return () => {
      document.removeEventListener('focusin', onFocus);
      document.removeEventListener('focusout', onBlur);
      observer.disconnect();
      clearTimeout(timer);
    };
  }, []);
}
