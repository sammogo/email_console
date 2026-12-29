import type { BusinessDetails, MissingPart } from '../campaigns/business-details.ts';
import { descriptionProblem } from '../templates/pictures.ts';
import {
  buildEmail,
  type BuildEmailResult,
  type EmailParts,
  type EmailProblem,
} from './build-email.ts';
import type { EmailMessage } from './email-sender.ts';

export interface PreviewedEmail {
  /** Only for the screen. Never send it. */
  email: EmailMessage;
  /** Everything that prevents the real email. */
  problems: EmailProblem[];
}

/** No customer has this code, so its link can unsubscribe nobody. */
const NO_CODE = 'preview';

/** Shown while there are no customers. */
export const EXAMPLE_CUSTOMER: EmailParts['customer'] = {
  email: 'ana@example.com',
  firstName: 'Ana',
  lastName: 'Example',
  linkCode: NO_CODE,
};

const DETAILS: Record<MissingPart, Partial<BusinessDetails>> = {
  name: { name: '[Business name]' },
  address: { address: '[Mailing address]' },
  contact: { email: '[Email address or phone number]' },
};
const TEXTS = { subject: '[Subject]', text: '[Text]' };

/**
 * Shows the email of buildEmail() on a screen. When that refuses, words in square brackets take the
 * place of what is missing, so that the owner still sees the rest.
 */
export function previewEmail(parts: EmailParts): PreviewedEmail {
  const result = buildEmail(parts);
  const problems = result.status === 'refused' ? result.problems : [];
  const { pictures = [], customer } = parts;
  const start = { ...parts, pictures, customer: { ...customer, linkCode: NO_CODE } };
  // repair() removes every problem, so this is never refused.
  const { email } = buildEmail(problems.reduce(repair, start)) as Extract<
    BuildEmailResult,
    { status: 'built' }
  >;
  return { email: { ...email, html: withoutAddresses(email.html) }, problems };
}

function repair(parts: Required<EmailParts>, problem: EmailProblem): Required<EmailParts> {
  const { template, customer, details } = parts;
  switch (problem.kind) {
    case 'incomplete-details':
      return {
        ...parts,
        details: problem.missing.reduce((all, part) => ({ ...all, ...DETAILS[part] }), details),
      };
    case 'empty':
      return { ...parts, template: { ...template, [problem.place]: TEXTS[problem.place] } };
    case 'invalid-button-address':
      return { ...parts, template: { ...template, buttonLabel: '', buttonUrl: '' } };
    // Both repair every picture at once, because leaving one out changes the numbers of the others.
    case 'missing-picture':
      return { ...parts, pictures: parts.pictures.filter((picture) => picture?.data.length) };
    case 'no-description':
    case 'long-description':
    case 'field-in-description':
      return {
        ...parts,
        pictures: parts.pictures.map(
          (picture) =>
            picture && {
              ...picture,
              alt: descriptionProblem(picture.alt) ? '[Description]' : picture.alt,
            },
        ),
      };
    case 'invalid-recipient':
      return { ...parts, customer: { ...customer, email: 'customer@example.com' } };
    case 'invalid-link-code':
      // The preview never uses the code of a customer.
      return parts;
    case 'invalid-site-address':
      return { ...parts, siteAddress: 'https://example.com' };
  }
}

/**
 * A frame without scripts still follows its links, so they get no address. That stops every kind of
 * press, and the style keeps their look. buildEmail() makes typed text safe, so only real links match.
 */
const withoutAddresses = (html: string): string =>
  html
    .replace('</head>', '<style>a{color:LinkText;text-decoration:underline}</style>\n</head>')
    .replace(/<a href="[^"]*"/g, '<a role="link" aria-disabled="true"');
