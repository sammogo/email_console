import type { TemplatePicture } from '../../modules/templates/pictures.ts';
import type {
  Template,
  TemplateStore,
  TemplateWithPictures,
} from '../../modules/templates/templates.ts';
import { fakeError } from './fake-error.ts';

/** Keeps templates in memory, counts reads, and can imitate a lost connection. */
export class FakeTemplates implements TemplateStore {
  offline = false;
  reads = 0;
  pictureReads = 0;
  readonly #templates = new Map<string, TemplateWithPictures>();

  async add(template: Template, pictures: TemplatePicture[]): Promise<void> {
    await this.#connect();
    this.#templates.set(template.id, { template, pictures });
  }

  async get(id: string): Promise<Template | undefined> {
    await this.#connect();
    this.reads += 1;
    return this.#templates.get(id)?.template;
  }

  async getWithPictures(id: string): Promise<TemplateWithPictures | undefined> {
    const template = await this.get(id);
    if (!template) return undefined;
    const { pictures } = this.#templates.get(id)!;
    this.pictureReads += pictures.length;
    return { template, pictures };
  }

  async list(): Promise<Template[]> {
    await this.#connect();
    this.reads += this.#templates.size;
    return [...this.#templates.values()].map(({ template }) => template);
  }

  async hasAny(): Promise<boolean> {
    await this.#connect();
    this.reads += Math.min(this.#templates.size, 1);
    return this.#templates.size > 0;
  }

  async replace(template: Template, pictures: TemplatePicture[]): Promise<boolean> {
    await this.#connect();
    if (!this.#templates.has(template.id)) return false;
    this.#templates.set(template.id, { template, pictures });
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
