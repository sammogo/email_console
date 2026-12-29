import type { TemplatePicture } from './pictures.ts';
import { EMPTY_TEMPLATE, type TemplateContent } from './templates.ts';

export interface StarterTemplate {
  /** Part of the web address. */
  id: string;
  content: TemplateContent;
}

const paragraphs = (...texts: string[]) => texts.join('\n\n');
const GREETING = 'Hi {{firstName}},';
const ENDING = 'Warm wishes,\n[your name]';

/**
 * The examples to start from. Every part that the owner must replace is in square brackets. There
 * is no button, because its address cannot be a part to replace.
 */
export const STARTER_TEMPLATES: readonly StarterTemplate[] = [
  {
    id: 'announcement',
    content: {
      ...EMPTY_TEMPLATE,
      name: 'Announcement',
      subject: 'News from [business name]',
      heading: '[your news in a few words]',
      text: paragraphs(
        GREETING,
        'We have some news to share with you: [your news].',
        '[one or two sentences with the details, such as the date and place]',
        'Do you have a question? Just reply to this email. We are happy to help.',
        ENDING,
      ),
    },
  },
  {
    id: 'promotion',
    content: {
      ...EMPTY_TEMPLATE,
      name: 'Promotion',
      subject: '[discount] off [product name]',
      heading: 'A little treat for you',
      text: paragraphs(
        GREETING,
        'It is a good time to treat yourself: you now get [discount] off [product name].',
        'The offer ends on [last day of the offer].',
        'How to order: [how to order]',
        ENDING,
      ),
    },
  },
  {
    id: 'new-product',
    content: {
      ...EMPTY_TEMPLATE,
      name: 'New product',
      subject: 'New: [product name]',
      heading: 'Say hello to [product name]',
      text: paragraphs(
        GREETING,
        'We have something new, and we are excited to show it to you: [product name].',
        '[one or two sentences about the product, such as its scent and size]',
        'Price: [price]\nHow to order: [how to order]',
        ENDING,
      ),
    },
  },
  {
    id: 'loyalty-thank-you',
    content: {
      ...EMPTY_TEMPLATE,
      name: 'Loyalty thank-you',
      subject: 'A thank-you from [business name]',
      heading: 'Thank you for your loyalty',
      text: paragraphs(
        GREETING,
        'Thank you for coming back to us. Customers like you mean a lot to our small business.',
        'We have a little gift for you: [your gift].',
        'How to get it: [how to get the gift]\nLast day: [last day]',
        ENDING,
      ),
    },
  },
];

/**
 * Lists the parts such as "[product name]" that are still in what customers read, each once. Warn
 * about them before sending, but never block it, because the owner may want the brackets.
 */
export function partsToReplace(
  content: TemplateContent,
  pictures: readonly Pick<TemplatePicture, 'alt'>[],
): string[] {
  const { subject, heading, text, buttonLabel, fallbacks } = content;
  const descriptions = pictures.map(({ alt }) => alt);
  const read = [
    ...[subject, heading, text, buttonLabel],
    ...descriptions,
    ...Object.values(fallbacks),
  ].join('\n');
  const parts = read.match(/\[[^[\]\r\n]+\]/g) ?? [];
  return [...new Set(parts.filter((part) => part.slice(1, -1).trim()))];
}
