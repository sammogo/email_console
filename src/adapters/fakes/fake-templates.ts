import type { Template, TemplateStore } from '../../modules/templates/templates.ts';
import { fakeError } from './fake-error.ts';

/** Keeps templates in memory, counts reads, and can imitate a lost connection. */
export class FakeTemplates implements TemplateStore {
  offline = false;
  reads = 0;
  readonly #templates = new Map<string, Template>();

  async add(template: Template): Promise<void> {
    await this.#connect();
    this.#templates.set(template.id, template);
  }

  async get(id: string): Promise<Template | undefined> {
    await this.#connect();
    this.reads += 1;
    return this.#templates.get(id);
  }

  async list(): Promise<Template[]> {
    await this.#connect();
    this.reads += this.#templates.size;
    return [...this.#templates.values()];
  }

  async replace(template: Template): Promise<boolean> {
    await this.#connect();
    if (!this.#templates.has(template.id)) return false;
    this.#templates.set(template.id, template);
    return true;
  }

  async remove(id: string): Promise<void> {
    await this.#connect();
    this.#templates.delete(id);
  }

  #connect(): Promise<void> {
    return this.offline
      ? Promise.reject(fakeError('unavailable', 'No connection.'))
      : Promise.resolve();
  }
}
