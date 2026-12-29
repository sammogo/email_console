import { useLayoutEffect, useRef, type RefObject } from 'react';

/**
 * Tells an action that takes a while whether its screen is still there. Check it before changing
 * the web address afterwards, because that would pull the owner away from where she is now. Also
 * a dialog does not keep her on a screen, because the Back button still works.
 */
export function useIsOpen(): RefObject<boolean> {
  const isOpen = useRef(false);
  useLayoutEffect(() => {
    isOpen.current = true;
    return () => {
      isOpen.current = false;
    };
  }, []);
  return isOpen;
}
