/**
 * The web address, and the question before unsaved changes are lost. There is one address bar, so
 * there is also one state for it here. A screen only calls useUnsavedChanges().
 */
import { useLayoutEffect, useSyncExternalStore } from 'react';

export const HOME = '#/';

type WayOut = () => Promise<void>;

/** The address of a screen with unsaved changes. The panel keeps showing it until she leaves. */
let held: string | undefined;
/** What stops when she leaves: typing, or restoring a backup. */
export type Leaving = 'changes' | 'restore';
let heldBy: Leaving = 'changes';
/** What she wants to do instead. It waits for her answer. */
let wayOut: WayOut | undefined;
const listeners = new Set<() => void>();

const changed = () => listeners.forEach((listener) => listener());
const readAddress = () => window.location.hash || HOME;

/** Leaves the screen with `go`, but asks first when something would be lost. */
export function leaveBy(go: WayOut): Promise<void> {
  if (held === undefined) return go();
  wayOut = go;
  changed();
  return Promise.resolve();
}

/** Asks before the address changes, so that "Keep editing" leaves no trace in the history. */
function onClick(event: MouseEvent) {
  // These open another tab or window, so nothing is lost here.
  if (held === undefined || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const link = (event.target as Element).closest<HTMLAnchorElement>('a[href^="#"]');
  if (!link || link.hash === held) return;
  event.preventDefault();
  void leaveBy(() => {
    window.location.hash = link.hash;
    return Promise.resolve();
  });
}

/** The Back button cannot be stopped, so the address has already changed here. */
function onAddress() {
  const hasLeft = held !== undefined && readAddress() !== held;
  wayOut = hasLeft ? () => Promise.resolve() : undefined;
  changed();
}

function watchAddress(listener: () => void) {
  listeners.add(listener);
  window.addEventListener('hashchange', onAddress);
  document.addEventListener('click', onClick);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('hashchange', onAddress);
    document.removeEventListener('click', onClick);
  };
}

function watchQuestion(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The address of the screen to show. Only the panel uses this. */
export const useAddress = (): string =>
  useSyncExternalStore(watchAddress, () => held ?? readAddress());

/** What she must decide about before she leaves, or nothing when there is no question. */
export const useLeaving = (): Leaving | undefined =>
  useSyncExternalStore(watchQuestion, () => (wayOut ? heldBy : undefined));

function release() {
  held = undefined;
  wayOut = undefined;
  changed();
}

/** Does what she wanted to do. When that fails, her changes are still there. */
export async function discardChanges(): Promise<void> {
  await wayOut?.();
  release();
}

export function keepEditing(): void {
  wayOut = undefined;
  // After the Back button, this puts the screen in front of the previous one again.
  if (held !== undefined && readAddress() !== held) window.history.pushState(null, '', held);
  changed();
}

const warn = (event: BeforeUnloadEvent) => event.preventDefault();

/**
 * While `unsaved` is true, every way out of this screen asks whether to discard the changes.
 * Closing or reloading the browser tab shows the browser's own warning.
 */
export function useUnsavedChanges(unsaved: boolean, by: Leaving = 'changes'): void {
  // A layout effect, so that it is up to date before anything else can happen.
  useLayoutEffect(() => {
    if (!unsaved) return;
    held = readAddress();
    heldBy = by;
    window.addEventListener('beforeunload', warn);
    return () => {
      window.removeEventListener('beforeunload', warn);
      release();
    };
  }, [unsaved, by]);
}
