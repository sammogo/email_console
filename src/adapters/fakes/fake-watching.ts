import type { StopWatching, Watcher } from '../../shared/watcher.ts';
import { fakeError } from './fake-error.ts';

/** What a fake tells about one of its entries. */
interface Watched<T> {
  read: () => T;
  isOffline: () => boolean;
  /** Called as often as Firestore counts a read: at first, and after each change. */
  onRead: () => void;
}

/** Tells watchers about entries in memory, as the real database does. */
export class FakeWatching {
  readonly #looks = new Set<() => void>();

  /** How many are watching now. */
  get count(): number {
    return this.#looks.size;
  }

  watch<T>({ read, isOffline, onRead }: Watched<T>, watcher: Watcher<T>): StopWatching {
    let last: { value: T; text: string } | undefined;
    const look = () => {
      if (isOffline()) {
        if (last) watcher.onValue(last.value, false);
        else watcher.onError(fakeError('unavailable', 'No connection.'));
        return;
      }
      const value = structuredClone(read());
      const text = JSON.stringify([value]);
      if (text !== last?.text) onRead();
      last = { value, text };
      watcher.onValue(value, true);
    };
    this.#looks.add(look);
    // As with a real database, the first answer comes later.
    queueMicrotask(() => {
      if (this.#looks.has(look)) look();
    });
    return () => this.#looks.delete(look);
  }

  /** Call this after changing an entry or losing the connection, so that everybody gets the news. */
  tell(): void {
    for (const look of this.#looks) look();
  }
}
