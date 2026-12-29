/** Receives a value that can change while a screen is open. */
export interface Watcher<T> {
  /**
   * Called with the value and after each change. `isLive` is false while the connection is lost.
   * The value is then the last one that was read, and it can be out of date.
   */
  onValue: (value: T, isLive: boolean) => void;
  /** The value is not known. After a lost connection, it can still follow later. */
  onError: (error: unknown) => void;
}

/** Ends watching. After this, the watcher is never called again. */
export type StopWatching = () => void;
