import type { Clock } from '../../shared/clock.ts';
import { toHex } from '../../shared/hex.ts';
import type { RandomBytes } from '../suppression/link-code.ts';
import {
  fieldMistakes,
  hasField,
  STANDARD_FALLBACKS,
  type Fallbacks,
  type FieldMistake,
} from './name-fields.ts';
import {
  cleanDescription,
  descriptionProblem,
  type DescriptionProblem,
  type PictureOpener,
  type TemplatePicture,
} from './pictures.ts';

/** What the owner writes. Everything is plain text, and only `text` can have several lines. */
export interface TemplateContent {
  /** Only for the owner. Several templates can have the same name. */
  name: string;
  subject: string;
  /** Can be empty. */
  heading: string;
  /** A blank line starts a new paragraph. */
  text: string;
  /** Empty when there is no button. Then the address is empty too. */
  buttonLabel: string;
  buttonUrl: string;
  fallbacks: Fallbacks;
}

export interface Template extends TemplateContent {
  id: string;
  updatedAt: Date;
}

export interface TemplateWithPictures {
  template: Template;
  /** In their order. */
  pictures: TemplatePicture[];
}

/** Every change happens in one step, so a template and its pictures always belong together. */
export interface TemplateStore {
  /** Doing this again with the same ID does not make a second template or more pictures. */
  add(template: Template, pictures: TemplatePicture[]): Promise<void>;
  /** Does not read the pictures. */
  get(id: string): Promise<Template | undefined>;
  getWithPictures(id: string): Promise<TemplateWithPictures | undefined>;
  /** Reads all templates, in any order, without their pictures. */
  list(): Promise<Template[]>;
  /** Reads at most one template. */
  hasAny(): Promise<boolean>;
  /**
   * The last save wins. Pictures that are not in the list are deleted. Returns false, and saves
   * nothing, when the template is gone.
   */
  replace(template: Template, pictures: TemplatePicture[]): Promise<boolean>;
  /** Also deletes the pictures. Does nothing when the template is already gone. */
  remove(id: string): Promise<void>;
}

export interface TemplateServices {
  templates: TemplateStore;
  pictures: PictureOpener;
  clock: Clock;
  randomBytes: RandomBytes;
}

/** Where a problem is. The three names mean their fallbacks. */
export type TemplatePlace = Exclude<keyof TemplateContent, 'fallbacks'> | keyof Fallbacks;

export type TemplateProblem =
  | { kind: 'empty'; place: TemplatePlace }
  | { kind: 'too-long'; place: TemplatePlace; limit: number }
  | (FieldMistake & { place: TemplatePlace })
  | { kind: 'field-in-fallback'; place: TemplatePlace }
  /** The first picture has the number 1. */
  | { kind: DescriptionProblem; picture: number }
  | { kind: 'no-button-address' | 'no-button-label' | 'invalid-address' };

export type SaveTemplateResult =
  | { status: 'saved'; template: Template }
  | { status: 'refused'; problems: TemplateProblem[] }
  /** It was deleted meanwhile, so nothing was saved. */
  | { status: 'missing' };

export const EMPTY_TEMPLATE: TemplateContent = {
  name: '',
  subject: '',
  heading: '',
  text: '',
  buttonLabel: '',
  buttonUrl: '',
  fallbacks: STANDARD_FALLBACKS,
};

/** The database rules have the same limits. */
const LIMITS: Record<TemplatePlace, number> = {
  name: 100,
  subject: 150,
  heading: 150,
  text: 10_000,
  buttonLabel: 50,
  buttonUrl: 2_000,
  firstName: 100,
  lastName: 100,
  fullName: 100,
};
const PLACES = Object.keys(LIMITS) as TemplatePlace[];
const REQUIRED: TemplatePlace[] = ['name', 'subject', 'text'];
/** Where fillIn() puts the names. */
const WITH_NAMES: TemplatePlace[] = ['subject', 'heading', 'text', 'buttonLabel'];

/** A host with a dot, and nothing that could end the address early inside HTML. */
const BUTTON_ADDRESS =
  /^https:\/\/[^\s"'<>{}\\/?#:]+\.[^\s"'<>{}\\/?#:]+(?::\d{1,5})?(?:[/?#][^\s"'<>{}\\]*)?$/;
/** Also works in Apps Script, which has no `URL`. */
export const isButtonAddress = (address: string): boolean => BUTTON_ADDRESS.test(address);
/** Word processors also use a vertical tab and the two Unicode line separators. */
export const LINE_BREAK = /\r\n|[\r\n\v\u2028\u2029]/g;

const oneLine = (text: string) => text.replace(LINE_BREAK, ' ').trim();

/** The texts as they are saved. */
export const clean = (typed: TemplateContent): TemplateContent => ({
  name: oneLine(typed.name),
  subject: oneLine(typed.subject),
  heading: oneLine(typed.heading),
  text: typed.text.replace(LINE_BREAK, '\n').trim(),
  buttonLabel: oneLine(typed.buttonLabel),
  buttonUrl: oneLine(typed.buttonUrl),
  fallbacks: {
    firstName: oneLine(typed.fallbacks.firstName),
    lastName: oneLine(typed.fallbacks.lastName),
    fullName: oneLine(typed.fallbacks.fullName),
  },
});

/** Lists everything that prevents saving. A mistake that is repeated in one place comes once. */
export function checkTemplate(typed: TemplateContent): TemplateProblem[] {
  const { fallbacks, ...content } = clean(typed);
  const texts: Record<TemplatePlace, string> = { ...content, ...fallbacks };
  const problems = PLACES.flatMap((place): TemplateProblem[] => {
    const text = texts[place];
    const limit = LIMITS[place];
    if (!text) return REQUIRED.includes(place) ? [{ kind: 'empty', place }] : [];
    const mistakes = new Map(
      (WITH_NAMES.includes(place) ? fieldMistakes(text) : []).map((found) => [found.text, found]),
    );
    return [
      ...(text.length > limit ? [{ kind: 'too-long' as const, place, limit }] : []),
      ...[...mistakes.values()].map((mistake) => ({ ...mistake, place })),
      // fillIn() does not look for fields in a fallback, so a customer would see the braces.
      ...(place in fallbacks && hasField(text)
        ? [{ kind: 'field-in-fallback' as const, place }]
        : []),
    ];
  });
  const { buttonLabel, buttonUrl } = content;
  if (buttonLabel && !buttonUrl) problems.push({ kind: 'no-button-address' });
  if (buttonUrl && !buttonLabel) problems.push({ kind: 'no-button-label' });
  if (buttonUrl && !(isButtonAddress(buttonUrl) && URL.canParse(buttonUrl))) {
    problems.push({ kind: 'invalid-address' });
  }
  return problems;
}

/** Make one ID per new template, and keep it when saving is tried again. */
export const newTemplateId = (randomBytes: RandomBytes): string => toHex(randomBytes(16));

async function save(
  clock: Clock,
  id: string,
  typed: TemplateContent,
  pictures: TemplatePicture[],
  store: (template: Template, pictures: TemplatePicture[]) => Promise<boolean>,
): Promise<SaveTemplateResult> {
  const problems = [...checkTemplate(typed), ...checkDescriptions(pictures)];
  if (problems.length > 0) return { status: 'refused', problems };
  const template = { ...clean(typed), id, updatedAt: clock.now() };
  const described = pictures.map((picture) => ({ ...picture, alt: cleanDescription(picture.alt) }));
  return (await store(template, described)) ? { status: 'saved', template } : { status: 'missing' };
}

/** She can change a description after adding the picture. */
const checkDescriptions = (pictures: TemplatePicture[]): TemplateProblem[] =>
  pictures.flatMap(({ alt }, index) => {
    const kind = descriptionProblem(alt);
    return kind ? [{ kind, picture: index + 1 }] : [];
  });

type SaveServices = Pick<TemplateServices, 'templates' | 'clock'>;

export const createTemplate = (
  { templates, clock }: { templates: Pick<TemplateStore, 'add'>; clock: Clock },
  id: string,
  typed: TemplateContent,
  pictures: TemplatePicture[] = [],
): Promise<SaveTemplateResult> =>
  save(clock, id, typed, pictures, async (...content) => {
    await templates.add(...content);
    return true;
  });

/** Saved pictures that are not in `pictures` are deleted. */
export const changeTemplate = (
  { templates, clock }: SaveServices,
  id: string,
  typed: TemplateContent,
  pictures: TemplatePicture[],
): Promise<SaveTemplateResult> =>
  save(clock, id, typed, pictures, (...content) => templates.replace(...content));

/**
 * Saves a copy with its own pictures and returns it, or nothing when the template is gone. Use the
 * same `copyId` when trying again, so that there is only one copy.
 */
export async function copyTemplate(
  { templates, clock }: SaveServices,
  id: string,
  copyId: string,
): Promise<Template | undefined> {
  const original = await templates.getWithPictures(id);
  if (!original) return undefined;
  const others = (await templates.list()).filter((template) => template.id !== copyId);
  const name = copyName(
    original.template.name,
    others.map((template) => template.name),
  );
  const copy = { ...original.template, id: copyId, name, updatedAt: clock.now() };
  await templates.add(copy, original.pictures);
  return copy;
}

/** "News (copy)", then "News (copy 2)". The end of a long name is cut off to make room. */
export function copyName(name: string, taken: string[]): string {
  const base = name.replace(/ \(copy(?: \d+)?\)$/, '');
  let copy: string;
  let number = 1;
  do {
    const ending = number === 1 ? ' (copy)' : ` (copy ${number})`;
    // An emoji can have two halves, and half of one cannot be saved.
    const start = base.slice(0, LIMITS.name - ending.length).replace(/[\uD800-\uDBFF]$/, '');
    copy = start.trimEnd() + ending;
    number += 1;
  } while (taken.includes(copy));
  return copy;
}
