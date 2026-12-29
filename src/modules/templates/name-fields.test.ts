import { describe, expect, it } from 'vitest';
import type { Customer } from '../contacts/customers.ts';
import {
  fieldMistakes,
  fieldValues,
  fillIn as fillInValues,
  STANDARD_FALLBACKS,
  type Fallbacks,
} from './name-fields.ts';

const fillIn = (
  text: string,
  customer: Pick<Customer, 'firstName' | 'lastName' | 'neutralGreeting'>,
  fallbacks: Fallbacks,
) => fillInValues(text, fieldValues(customer, fallbacks));

const ana = { firstName: 'Ana', lastName: 'Lopez' };
const onlyFirst = { firstName: 'Ana', lastName: '' };
const nameless = { firstName: '', lastName: '' };
const noFallbacks = { firstName: '', lastName: '', fullName: '' };

describe('fillIn', () => {
  it('EC-023: treats a name or fallback of only invisible characters as empty', () => {
    const invisible = { firstName: '\u0001', lastName: '\n\u007f' };
    const fallbacks = { firstName: '\u0002', lastName: 'friend', fullName: ' there\u0001' };
    expect(fieldValues(invisible, fallbacks)).toEqual({
      firstName: '',
      lastName: 'friend',
      fullName: 'there',
    });
  });

  it('AC-1: fills in all three names', () => {
    const text = '{{firstName}}, {{lastName}}, {{fullName}}';
    expect(fillIn(text, ana, STANDARD_FALLBACKS)).toBe('Ana, Lopez, Ana Lopez');
  });

  it('AC-2: uses the fallback for a missing name', () => {
    const fallbacks = { ...noFallbacks, firstName: 'there' };
    expect(fillIn('Hi {{firstName}}', nameless, fallbacks)).toBe('Hi there');
  });

  it.each([
    [onlyFirst, 'Ana'],
    [{ firstName: '', lastName: 'Lopez' }, 'Lopez'],
    [{ firstName: ' Ana ', lastName: '  ' }, 'Ana'],
  ])('AC-3: gives a full name without extra spaces for %j', (customer, expected) => {
    expect(fillIn('{{fullName}}', customer, STANDARD_FALLBACKS)).toBe(expected);
  });

  it('AC-4: uses every fallback for a neutral greeting', () => {
    const neutral = { ...ana, neutralGreeting: true as const };
    const fallbacks = { firstName: 'there', lastName: 'friend', fullName: 'dear customer' };
    expect(fillIn('Hi {{firstName}}', neutral, fallbacks)).toBe('Hi there');
    expect(fillIn('{{firstName}}/{{lastName}}/{{fullName}}', neutral, fallbacks)).toBe(
      'there/friend/dear customer',
    );
  });

  it('AC-6: never treats text inside a name or a fallback as a field', () => {
    const customer = { firstName: '{{lastName}}', lastName: '' };
    expect(fillIn('Hi {{firstName}}', customer, noFallbacks)).toBe('Hi {{lastName}}');
    const fallbacks = { ...noFallbacks, firstName: '{{fullName}}' };
    expect(fillIn('Hi {{firstName}}', nameless, fallbacks)).toBe('Hi {{fullName}}');
  });

  it.each(['$&', "$1 $$ $` $'", '$<name>'])('keeps the special characters in "%s"', (name) => {
    expect(fillIn('Hi {{firstName}}!', { firstName: name, lastName: '' }, noFallbacks)).toBe(
      `Hi ${name}!`,
    );
  });

  it('AC-7: leaves no space before the comma when the value is empty', () => {
    expect(fillIn('Dear {{lastName}}, hello', onlyFirst, STANDARD_FALLBACKS)).toBe('Dear, hello');
  });

  it.each([
    ['between words', 'Hi {{lastName}} and welcome', 'Hi and welcome'],
    ['at the start', '{{lastName}} hello', 'hello'],
    ['at the end', 'Hello {{lastName}}', 'Hello'],
    ['before a space at the end', 'Hello {{lastName}} \nBye', 'Hello\nBye'],
    ['at the end of a line', 'Hello {{lastName}}\r\nBye', 'Hello\r\nBye'],
    ['at the start of a line', 'Hello\n  {{lastName}} bye', 'Hello\n  bye'],
    ['alone on a line', 'Hello\n{{lastName}}\nBye', 'Hello\n\nBye'],
    ['in brackets', 'Hi ({{lastName}} Ana {{lastName}}) you', 'Hi (Ana) you'],
    ['inside a word', 'a{{lastName}}b', 'ab'],
    ['after a word', 'a{{lastName}} b', 'a b'],
    ['before a word', 'a {{lastName}}b', 'a b'],
    ['several times', 'Dear {{lastName}} {{ LASTNAME }}, hello', 'Dear, hello'],
    ['before a filled field', 'Hi {{lastName}} {{firstName}}!', 'Hi Ana!'],
    ['after a filled field', 'Hi {{firstName}} {{lastName}}!', 'Hi Ana!'],
    ['before a space that the owner typed', 'Salut {{lastName}}\u00a0!', 'Salut\u00a0!'],
  ])('closes the gap of an empty field %s', (_place, text, expected) => {
    expect(fillIn(text, onlyFirst, STANDARD_FALLBACKS)).toBe(expected);
  });

  it.each([
    ["{{firstName}} {{lastName}}'s gift", "Ana's gift"],
    ['{{firstName}} {{lastName}}’s gift', 'Ana’s gift'],
    ['We say "Dear {{lastName}}"', 'We say "Dear"'],
    ['"{{lastName}} Ana"', '"Ana"'],
  ])('closes the gap next to straight and curly quotes in %s', (text, expected) => {
    expect(fillIn(text, onlyFirst, STANDARD_FALLBACKS)).toBe(expected);
  });

  it.each([
    ['Dear {{lastName}} "friend"', 'Dear "friend"'],
    ["Dear {{lastName}} 'friend'", "Dear 'friend'"],
    ['"Ana" {{lastName}} hello', '"Ana" hello'],
    ['"Ana"{{lastName}} hello', '"Ana" hello'],
    ["the girls' {{lastName}} gift", "the girls' gift"],
    ["the girls'{{lastName}} gift", "the girls' gift"],
    ['Dear {{lastName}}"friend"', 'Dear "friend"'],
    ['Dear {{lastName}}"{{firstName}}"', 'Dear "Ana"'],
  ])('keeps the needed space next to a straight quote in %s', (text, expected) => {
    expect(fillIn(text, onlyFirst, STANDARD_FALLBACKS)).toBe(expected);
  });

  it.each([
    ['We say "{{lastName}} Ana"', 'We say "Ana"'],
    ["Hi\n'{{lastName}} Ana'", "Hi\n'Ana'"],
    ['("{{lastName}} Ana")', '("Ana")'],
    [`"'{{lastName}} Ana {{lastName}}'"`, `"'Ana'"`],
    ['"Dear {{lastName}}", she said', '"Dear", she said'],
    ['"Dear {{lastName}}" she said', '"Dear" she said'],
  ])('closes the gap inside straight quotes in %s', (text, expected) => {
    expect(fillIn(text, onlyFirst, STANDARD_FALLBACKS)).toBe(expected);
  });

  it.each([
    ["Dear {{lastName}}'s", "Dear's"],
    ["Say 'Dear {{lastName}}' now", "Say 'Dear' now"],
    ['Say "a {{lastName}} {{lastName}}" now', 'Say "a" now'],
    ['Say "{{lastName}} {{lastName}} b"', 'Say "b"'],
    ["the girls' {{lastName}}, hello", "the girls', hello"],
    ["rock 'n' {{lastName}} roll", "rock 'n' roll"],
    ['Hi {{lastName}} {{lastName}} {{lastName}} you', 'Hi you'],
    ['Hi {{lastName}}\n{{lastName}}\n{{lastName}} you', 'Hi\n\nyou'],
    ['{{lastName}} {{lastName}}', ''],
  ])('QA: leaves the right gap for %j', (text, expected) => {
    expect(fillIn(text, onlyFirst, STANDARD_FALLBACKS)).toBe(expected);
  });

  // Takes far longer than the time limit of a test when the time grows with the square.
  it('stays fast with a very long run of spaces', () => {
    const spaces = ' '.repeat(300_000);
    expect(fillIn(`a${spaces}b {{lastName}}`, onlyFirst, STANDARD_FALLBACKS)).toBe(`a${spaces}b`);
  });

  it('keeps spaces, line breaks and punctuation elsewhere', () => {
    const text = '  One  two , three\t!\n\n\n Dear {{lastName}}, hello  \n ';
    expect(fillIn(text, onlyFirst, STANDARD_FALLBACKS)).toBe(
      '  One  two , three\t!\n\n\n Dear, hello  \n ',
    );
    expect(fillIn('Hi  {{firstName}} , you', onlyFirst, noFallbacks)).toBe('Hi  Ana , you');
  });

  it('accepts spaces and capitals in a field, and the same field several times', () => {
    const text = '{{ firstName }} {{FIRSTNAME}} {{firstName}}';
    expect(fillIn(text, ana, STANDARD_FALLBACKS)).toBe('Ana Ana Ana');
  });

  it('counts a name or fallback of only spaces as missing', () => {
    const blank = { firstName: ' \t\u00a0', lastName: '  ' };
    const text = 'Hi {{firstName}}, {{fullName}}';
    expect(fillIn(text, blank, STANDARD_FALLBACKS)).toBe('Hi there, there');
    expect(fillIn('Hi {{firstName}}!', blank, { ...noFallbacks, firstName: '  ' })).toBe('Hi!');
  });

  it.each(["Zoë D'Émile-Ñandú", 'x'.repeat(10_000)])('keeps a special or long name', (name) => {
    expect(fillIn('Hi {{firstName}}!', { firstName: name, lastName: '' }, noFallbacks)).toBe(
      `Hi ${name}!`,
    );
  });

  it('leaves unknown fields and text without fields as they are', () => {
    const text = 'Hi {{nickname}} {{}} {{firstName';
    expect(fillIn(text, ana, STANDARD_FALLBACKS)).toBe(text);
    expect(fillIn('', ana, STANDARD_FALLBACKS)).toBe('');
  });
});

it('has the standard fallbacks', () => {
  expect(STANDARD_FALLBACKS).toEqual({ firstName: 'there', lastName: '', fullName: 'there' });
});

describe('fieldMistakes', () => {
  it('AC-5: reports unknown and unfinished fields with their exact text', () => {
    expect(fieldMistakes('Hi {{nickname}}, or {{firstName')).toEqual([
      { kind: 'unknown', text: '{{nickname}}' },
      { kind: 'unfinished', text: '{{firstName' },
    ]);
  });

  it.each(['', 'Hi { you }', '{{firstName}} {{ LASTNAME }}{{fullName}}', '{{{firstName}}}'])(
    'finds nothing wrong in "%s"',
    (text) => {
      expect(fieldMistakes(text)).toEqual([]);
    },
  );

  it.each([
    ['{{ first name }}', 'unknown', '{{ first name }}'],
    ['{{}}', 'unknown', '{{}}'],
    ['Hi {{firstName, welcome', 'unfinished', '{{firstName'],
    ['Hi {{ firstName } you', 'unfinished', '{{ firstName }'],
    ['Hi {{firstName {{lastName}}', 'unfinished', '{{firstName'],
    ['Hi {{{firstName', 'unfinished', '{{firstName'],
    ['Hi {firstName}} you', 'unfinished', '{firstName}}'],
    ['Hi firstName}} you', 'unfinished', 'firstName}}'],
    ['Hi {{', 'unfinished', '{{'],
    ['EC-016: Hi {firstName}, you', 'unfinished', '{firstName}'],
    ['EC-016: Hi { FULLNAME }', 'unfinished', '{ FULLNAME }'],
  ])('reports the mistake in "%s" as %s', (text, kind, mistake) => {
    expect(fieldMistakes(text)).toEqual([{ kind, text: mistake }]);
  });
});
