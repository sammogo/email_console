import { describe, expect, it } from 'vitest';
import { fieldValues, fillIn } from './name-fields.ts';
import { partsToReplace, STARTER_TEMPLATES } from './starter-templates.ts';
import { checkTemplate, EMPTY_TEMPLATE, type TemplateContent } from './templates.ts';

const nameless = { firstName: '', lastName: '' };
const everyText = ({ subject, heading, text, buttonLabel }: TemplateContent) =>
  [subject, heading, text, buttonLabel].join('\n');

it('EC-019: has the four examples in their order', () => {
  expect(STARTER_TEMPLATES.map(({ id, content }) => [id, content.name])).toEqual([
    ['announcement', 'Announcement'],
    ['promotion', 'Promotion'],
    ['new-product', 'New product'],
    ['loyalty-thank-you', 'Loyalty thank-you'],
  ]);
});

describe.each(STARTER_TEMPLATES)('EC-019: the example $id', ({ content }) => {
  it('AC-4: has no problems and uses the first name', () => {
    expect(checkTemplate(content)).toEqual([]);
    expect(content.text).toContain('{{firstName}}');
  });

  it('AC-5: greets a customer without a name with "Hi there"', () => {
    const values = fieldValues(nameless, content.fallbacks);
    expect(fillIn(everyText(content), values)).not.toContain('{{');
    expect(fillIn(content.text, values).split('\n')[0]).toBe('Hi there,');
  });
});

describe('EC-019 AC-6: the parts to replace', () => {
  // The full texts, so that a bracket or word that is lost in any place is noticed.
  it.each([
    {
      name: 'Announcement',
      subject: 'News from [business name]',
      heading: '[your news in a few words]',
      text: `Hi {{firstName}},

We have some news to share with you: [your news].

[one or two sentences with the details, such as the date and place]

Do you have a question? Just reply to this email. We are happy to help.

Warm wishes,
[your name]`,
    },
    {
      name: 'Promotion',
      subject: '[discount] off [product name]',
      heading: 'A little treat for you',
      text: `Hi {{firstName}},

It is a good time to treat yourself: you now get [discount] off [product name].

The offer ends on [last day of the offer].

How to order: [how to order]

Warm wishes,
[your name]`,
    },
    {
      name: 'New product',
      subject: 'New: [product name]',
      heading: 'Say hello to [product name]',
      text: `Hi {{firstName}},

We have something new, and we are excited to show it to you: [product name].

[one or two sentences about the product, such as its scent and size]

Price: [price]
How to order: [how to order]

Warm wishes,
[your name]`,
    },
    {
      name: 'Loyalty thank-you',
      subject: 'A thank-you from [business name]',
      heading: 'Thank you for your loyalty',
      text: `Hi {{firstName}},

Thank you for coming back to us. Customers like you mean a lot to our small business.

We have a little gift for you: [your gift].

How to get it: [how to get the gift]
Last day: [last day]

Warm wishes,
[your name]`,
    },
  ])('are all in square brackets in the exact text of $name', (expected) => {
    const example = STARTER_TEMPLATES.find(({ content }) => content.name === expected.name);
    expect(example?.content).toEqual({ ...EMPTY_TEMPLATE, ...expected });
  });

  it.each(STARTER_TEMPLATES)(
    'leave no made-up facts outside the brackets in $id',
    ({ content }) => {
      // A price, date or address could be sent by mistake.
      const rest = everyText(content).replace(/\[[^\]]*\]/g, '');
      expect(rest).not.toMatch(/[\d%$€£@[\]]|https?:|www\./);
    },
  );

  // partsToReplace() names a part once, so it does not notice brackets that are missing in one of
  // two places, such as "New: product name" in the subject above "[product name]" in the text.
  it.each(STARTER_TEMPLATES)('have their brackets in every place in $id', ({ content }) => {
    const parts = partsToReplace(content, []);
    expect(parts.length).toBeGreaterThan(0);
    const rest = everyText(content).replace(/\[[^\]]*\]/g, '');
    expect(parts.filter((part) => rest.includes(part.slice(1, -1)))).toEqual([]);
  });
});

describe('EC-019 AC-7: naming the parts that are still there', () => {
  const partsOf = (change: Partial<TemplateContent>) =>
    partsToReplace({ ...EMPTY_TEMPLATE, ...change }, []);

  it('EC-041: finds a part in the description of a picture', () => {
    const content = { ...EMPTY_TEMPLATE, text: '[price]' };
    const pictures = [{ alt: 'A rose' }, { alt: 'Our [product name] for [price]' }];
    expect(partsToReplace(content, pictures)).toEqual(['[price]', '[product name]']);
  });

  it.each(['subject', 'heading', 'text', 'buttonLabel'] as const)(
    'finds a part in the %s',
    (place) => {
      expect(partsOf({ [place]: 'Try [product name] now' })).toEqual(['[product name]']);
    },
  );

  it('finds a part in the words for a missing name', () => {
    const fallbacks = { firstName: '[friend]', lastName: '', fullName: '' };
    expect(partsOf({ fallbacks })).toEqual(['[friend]']);
  });

  it('names each part once, in the order of the email', () => {
    expect(partsOf({ subject: '[b] and [a]', heading: '[a]', text: '[c][b]' })).toEqual([
      '[b]',
      '[a]',
      '[c]',
    ]);
  });

  it('also names brackets that the owner typed herself, which do not prevent saving', () => {
    const content = { ...EMPTY_TEMPLATE, name: 'News', subject: 'Hello', text: 'Open [see map]' };
    expect(partsToReplace(content, [])).toEqual(['[see map]']);
    expect(checkTemplate(content)).toEqual([]);
  });

  it.each([
    ['', []],
    ['No brackets', []],
    ['[] [ ]', []],
    ['[open', []],
    ['closed]', []],
    ['[two\nlines]', []],
    ['[[product name]]', ['[product name]']],
    ['[open [price]', ['[price]']],
  ])('finds the right parts in %j', (text, expected) => {
    expect(partsOf({ text })).toEqual(expected);
  });

  it('ignores what customers do not read', () => {
    const buttonUrl = 'https://example.com/?item[one]=1';
    expect(partsOf({ name: 'News [old]', buttonUrl })).toEqual([]);
  });
});
