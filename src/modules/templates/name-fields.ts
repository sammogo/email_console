import { oneLine } from '../../shared/one-line.ts';
import { fullName, type Customer } from '../contacts/customers.ts';

/** The texts that replace missing names. They can be empty. */
export type Fallbacks = Record<'firstName' | 'lastName' | 'fullName', string>;

/** What a new template starts with. */
export const STANDARD_FALLBACKS: Fallbacks = {
  firstName: 'there',
  lastName: '',
  fullName: 'there',
};

export interface FieldMistake {
  kind: 'unknown' | 'unfinished';
  /** Exactly as typed, such as "{{nickname}}" or "{{firstName". */
  text: string;
}

const NAMES = 'firstName|lastName|fullName';
const field = (names: string) => `\\{\\{\\s*(?:${names})\\s*\\}\\}`;
/** A space or tab, but not a line break. */
const SPACE = '[^\\S\\r\\n]';

const ONE_FIELD = new RegExp(`^${field(NAMES)}$`, 'i');
const FIELD_LIKE = new RegExp(
  [
    field(NAMES),
    // Any other finished field. Of three braces, the last two start the field.
    '\\{\\{(?!\\{)[^{}]*\\}\\}',
    // A start without an end, up to the end of the first word.
    `\\{\\{(?!\\{)${SPACE}*[^\\s{}.,;:!?]*(?:${SPACE}*\\})?`,
    // An end without a start.
    `(?:\\{\\s*)?(?:${NAMES})\\s*\\}\\}`,
    // One of our names in single braces.
    `\\{\\s*(?:${NAMES})\\s*\\}`,
  ].join('|'),
  'gi',
);

// Both look at two characters, because a straight quote can open or close. It opens at the start of
// a word. Right after a field it closes or is an apostrophe, but a " before a word opens.
const LINE_START_OR_OPENING = /^["']?$|[\r\n([“‘«¿¡]$|[\s([“‘«¿¡"']["']$/;
const LINE_END_OR_CLOSING = /^(?:$|[\r\n.,;:!?…)\]”’»']|"(?![\p{L}\p{N}{]))/u;

/** What takes the place of each field. */
export type FieldValues = Record<keyof Fallbacks, string>;

/** The only place that decides whether a name is empty, and what is used in its place. */
export function fieldValues(
  customer: Pick<Customer, 'firstName' | 'lastName' | 'neutralGreeting'>,
  fallbacks: Fallbacks,
): FieldValues {
  const names = customer.neutralGreeting ? { firstName: '', lastName: '' } : customer;
  const firstName = oneLine(names.firstName);
  const lastName = oneLine(names.lastName);
  return {
    firstName: firstName || oneLine(fallbacks.firstName),
    lastName: lastName || oneLine(fallbacks.lastName),
    fullName: fullName({ firstName, lastName }) || oneLine(fallbacks.fullName),
  };
}

/**
 * Replaces the name fields in a plain text with values from fieldValues(). The result is plain text
 * too, so make it safe before using it in HTML. An empty value also closes the gap around its field.
 */
export function fillIn(text: string, { firstName, lastName, fullName }: FieldValues): string {
  const values = { firstname: firstName, lastname: lastName, fullname: fullName };
  const empty = Object.entries(values).flatMap(([name, value]) => (value ? [] : [name]));
  // (?!) matches nothing.
  const emptyField = field(empty.join('|') || '(?!)');
  // Trying only the start of a run of spaces keeps this fast for long runs.
  const emptyFields = `(?<!${SPACE})(${SPACE}*)${emptyField}(?:${SPACE}*${emptyField})*${SPACE}*`;
  // One pass, so that a "{{lastName}}" inside a name stays as it is.
  return text.replace(
    new RegExp(`${emptyFields}|\\{\\{\\s*(${NAMES})\\s*\\}\\}`, 'gi'),
    (match: string, before: string, name: string | undefined, start: number) => {
      if (name) return values[name.toLowerCase() as keyof typeof values];
      const end = start + match.length;
      return gap(
        match,
        before,
        text.slice(Math.max(0, start - 2), start),
        text.slice(end, end + 2),
      );
    },
  );
}

/** Returns the space that stays where empty fields and the spaces around them were. */
function gap(match: string, before: string, previous: string, next: string): string {
  if (LINE_START_OR_OPENING.test(previous)) return before;
  const spaceFollows = !match.endsWith('}}');
  // A space that the owner typed before punctuation stays, as in the French "Salut {{lastName}} !".
  const closes = spaceFollows ? /^(?:$|[\r\n])/ : LINE_END_OR_CLOSING;
  if (closes.test(next)) return '';
  return match.replace(/\{\{[^}]*\}\}/g, '').slice(-1);
}

/** Finds correct fields as well as mistakes. Fallbacks have neither, because nothing fills them in. */
export const hasField = (text: string): boolean => text.search(FIELD_LIKE) >= 0;

/** Lists the unknown and unfinished fields in the order of the text. */
export function fieldMistakes(text: string): FieldMistake[] {
  return (text.match(FIELD_LIKE) ?? [])
    .filter((found) => !ONE_FIELD.test(found))
    .map((found) => ({
      kind: /^\{\{.*\}\}$/s.test(found) ? 'unknown' : 'unfinished',
      text: found,
    }));
}
