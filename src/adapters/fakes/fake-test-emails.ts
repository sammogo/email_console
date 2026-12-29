import type { NewTestEmail, TestEmailStore } from '../../modules/sending/test-email.ts';
import { isOpenTest, readTestStatus, type TestStatus } from '../../modules/sending/test-status.ts';
import type { TemplatePicture } from '../../modules/templates/pictures.ts';
import { fakeError } from './fake-error.ts';

interface Saved {
  id: string;
  data: Record<string, unknown>;
  pictures: TemplatePicture[];
}

interface Watcher {
  id: string;
  onStatus: (status: TestStatus) => void;
  onError: (error: unknown) => void;
}

/** Keeps test emails in memory. It can imitate a lost connection and the cloud job. */
export class FakeTestEmails implements TestEmailStore {
  offline = false;
  readonly saved: Saved[] = [];
  /** Everybody who is watching at this moment. */
  readonly watchers = new Set<Watcher>();

  async request(
    contentId: string,
    test: NewTestEmail,
    pictures: TemplatePicture[],
  ): Promise<string> {
    await Promise.resolve();
    if (this.offline) throw fakeError('unavailable', 'No connection.');
    const same = this.saved.filter(({ id }) => id.startsWith(`${contentId}-`));
    const open = same.find(({ data }) => isOpenTest(data['status']));
    if (open) return open.id;
    const id = `${contentId}-${same.length + 1}`;
    this.saved.push({ id, data: { ...test }, pictures });
    return id;
  }

  watch(id: string, onStatus: Watcher['onStatus'], onError: Watcher['onError']): () => void {
    const watcher = { id, onStatus, onError };
    this.watchers.add(watcher);
    onStatus(readTestStatus(this.#find(id).data));
    return () => this.watchers.delete(watcher);
  }

  /** Does what the cloud job does. */
  change(id: string, data: Record<string, unknown>): void {
    const saved = this.#find(id);
    saved.data = { ...saved.data, ...data };
    for (const watcher of this.watchers) {
      if (watcher.id === id) watcher.onStatus(readTestStatus(saved.data));
    }
  }

  /** The database refuses to go on, as when the account loses its access. */
  stopWatching(error: Error): void {
    for (const watcher of this.watchers) watcher.onError(error);
  }

  #find = (id: string): Saved => this.saved.find((one) => one.id === id)!;
}
