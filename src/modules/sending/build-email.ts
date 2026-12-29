import {
  checkDetails,
  footerText,
  type BusinessDetails,
  type MissingPart,
} from '../campaigns/business-details.ts';
import { oneLine } from '../../shared/one-line.ts';
import type { Customer } from '../contacts/customers.ts';
import { cleanAddress, isValidAddress } from '../suppression/address.ts';
import { fieldValues, fillIn, type FieldValues } from '../templates/name-fields.ts';
import {
  cleanDescription,
  descriptionProblem,
  type DescriptionProblem,
  type TemplatePicture,
} from '../templates/pictures.ts';
import { isButtonAddress, LINE_BREAK, type TemplateContent } from '../templates/templates.ts';
import type { EmailMessage, EmailPicture } from './email-sender.ts';

export interface EmailParts {
  template: Omit<TemplateContent, 'name'>;
  /**
   * All pictures of the template in their order, with `undefined` for one that could not be read.
   * Give an empty list only when the template has none, because nothing else notices that they are
   * gone.
   */
  pictures: readonly (TemplatePicture | undefined)[];
  customer: Pick<Customer, 'email' | 'firstName' | 'lastName' | 'linkCode' | 'neutralGreeting'>;
  details: BusinessDetails;
  /** Where the unsubscribe page is, such as "https://shop.example.com". */
  siteAddress: string;
}

export type EmailProblem =
  | { kind: 'incomplete-details'; missing: MissingPart[] }
  /** Nothing is left after filling in the names. */
  | { kind: 'empty'; place: 'subject' | 'text' }
  /** The first picture has the number 1. */
  | { kind: 'missing-picture'; picture: number }
  | { kind: DescriptionProblem; picture: number }
  | {
      kind:
        | 'invalid-recipient'
        | 'invalid-link-code'
        | 'invalid-site-address'
        | 'invalid-button-address';
    };

export type BuildEmailResult =
  { status: 'built'; email: EmailMessage } | { status: 'refused'; problems: EmailProblem[] };

type NamedPicture = TemplatePicture & EmailPicture;

/** Real codes are longer, but a test email has the code "test". */
const LINK_CODE = /^[a-z0-9]+$/i;
/** Only the local mode uses the http address. */
const SITE_ADDRESS =
  /^(?:https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+|http:\/\/127\.0\.0\.1)(?::\d{1,5})?\/?$/;

/** These characters stand for names while looking for web addresses. No cleaned text has them. */
const MARKS: FieldValues = { firstName: '\u0001', lastName: '\u0002', fullName: '\u0003' };
const FIELDS = Object.keys(MARKS) as (keyof FieldValues)[];

// A web address in a text ends at a space, quote, dash or bracket, but "(...)" inside it belongs to
// it. Punctuation at its end belongs to the sentence. An address that continues with a name is not
// one that the owner wrote, so it stays plain text.
const LETTER = '[^\\s\\p{Cc}\\p{Cf}<>{}|\\\\"\'“”„‘’‚«»‹›–—()\\[\\]]';
const PART = `(?:${LETTER}|\\(${LETTER}*\\)|\\[${LETTER}*\\])`;
const WEB_ADDRESS = new RegExp(
  `(https?://(?=[\\p{L}\\p{N}])(?!${PART}*[${Object.values(MARKS).join('')}])${PART}+(?<![.,;:!?…]))`,
  'iu',
);

/**
 * Makes the exact email for one customer. The preview, the test and the campaign all use it.
 * Returns either a complete email or everything that prevents it.
 */
export function buildEmail({
  template,
  pictures,
  customer,
  details,
  siteAddress,
}: EmailParts): BuildEmailResult {
  const { fill, show } = nameFiller(fieldValues(customer, template.fallbacks));
  const subject = show(fill(oneLine(template.subject))).trim();
  const heading = show(fill(oneLine(template.heading))).trim();
  const label = show(fill(oneLine(template.buttonLabel))).trim();
  const buttonUrl = oneLine(template.buttonUrl);
  // The names are still marks here.
  const text = fill(severalLines(template.text)).trim();
  const business = {
    name: oneLine(details.name),
    address: severalLines(details.address),
    email: oneLine(details.email),
    phone: oneLine(details.phone),
  };

  const problems: EmailProblem[] = [];
  const check = checkDetails(business);
  if (check.status === 'incomplete') {
    problems.push({ kind: 'incomplete-details', missing: check.missing });
  }
  problems.push(...customerProblems(customer));
  if (!SITE_ADDRESS.test(siteAddress)) problems.push({ kind: 'invalid-site-address' });
  if (!subject) problems.push({ kind: 'empty', place: 'subject' });
  if (!text) problems.push({ kind: 'empty', place: 'text' });
  if ((label || buttonUrl) && !isButtonAddress(buttonUrl)) {
    problems.push({ kind: 'invalid-button-address' });
  }
  const named: NamedPicture[] = [];
  pictures.forEach((picture, index) => {
    const number = index + 1;
    if (!picture?.data.length) {
      problems.push({ kind: 'missing-picture', picture: number });
      return;
    }
    const kind = descriptionProblem(picture.alt);
    if (kind) problems.push({ kind, picture: number });
    named.push({ ...picture, name: `picture${number}`, alt: cleanDescription(picture.alt) });
  });
  if (problems.length > 0) return { status: 'refused', problems };

  const above = named.filter(({ position }) => position === 'above');
  const below = named.filter(({ position }) => position !== 'above');
  const paragraphs = text.split(/\n\s*\n/);
  const footer = footerText(business);
  // The code comes after "#", so that it never reaches the web server or its logs.
  const unsubscribeUrl = `${siteAddress.replace(/\/$/, '')}/unsubscribe#${customer.linkCode}`;
  return {
    status: 'built',
    email: {
      to: cleanAddress(customer.email),
      senderName: business.name,
      subject,
      html: page(subject, [
        ...(heading ? [headingHtml(heading)] : []),
        ...above.map(pictureHtml),
        ...paragraphs.map((paragraph) => paragraphHtml(paragraph, show)),
        ...below.map(pictureHtml),
        ...(label ? [buttonHtml(label, buttonUrl)] : []),
        footerHtml(footer, unsubscribeUrl),
      ]),
      text: [
        ...(heading ? [heading] : []),
        ...above.map(pictureText),
        ...paragraphs.map(show),
        ...below.map(pictureText),
        ...(label ? [`${label}\n${buttonUrl}`] : []),
        `${footer}\nUnsubscribe: ${unsubscribeUrl}`,
      ].join('\n\n'),
      ...(named.length > 0 && {
        pictures: named.map(({ name, type, data }) => ({ name, type, data })),
      }),
    },
  };
}

/** The problems that are the same in every template. */
function customerProblems({ email, linkCode }: EmailParts['customer']): EmailProblem[] {
  const problems: EmailProblem[] = [];
  if (!isValidAddress(cleanAddress(email))) problems.push({ kind: 'invalid-recipient' });
  if (!LINK_CODE.test(linkCode)) problems.push({ kind: 'invalid-link-code' });
  return problems;
}

/**
 * Customers with the same result have the same problems in buildEmail(), when everything else is the
 * same. Of the names, only whether a value is empty can make a problem. Extend this when
 * buildEmail() starts to check anything else about a customer.
 */
export function problemGroup(
  customer: EmailParts['customer'],
  fallbacks: EmailParts['template']['fallbacks'],
): string {
  const values = fieldValues(customer, fallbacks);
  return JSON.stringify([customerProblems(customer), FIELDS.map((name) => values[name] === '')]);
}

const severalLines = (text: string): string =>
  text.replace(LINE_BREAK, '\n').replace(/[^\P{Cc}\n]/gu, ' ');

/** `fill` puts marks where the names belong, and `show` replaces the marks with the names. */
function nameFiller(values: FieldValues) {
  // fillIn() must still see which values are empty.
  const hidden: FieldValues = {
    firstName: values.firstName && MARKS.firstName,
    lastName: values.lastName && MARKS.lastName,
    fullName: values.fullName && MARKS.fullName,
  };
  return {
    fill: (text: string): string => fillIn(text, hidden),
    show: (text: string): string =>
      FIELDS.reduce((shown, name) => shown.split(MARKS[name]).join(values[name]), text),
  };
}

/** The only place that makes plain text safe for HTML, also inside quotes. */
const safe = (text: string): string =>
  text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const withBreaks = (html: string): string => html.replace(/\n/g, '<br>');

const headingHtml = (heading: string): string =>
  `<h1 style="margin:0 0 16px;font-size:24px;line-height:1.3">${safe(heading)}</h1>`;

function paragraphHtml(paragraph: string, show: (text: string) => string): string {
  // Splitting with a group puts the addresses at the odd places.
  const parts = paragraph.split(WEB_ADDRESS).map((part, index) => {
    const shown = safe(show(part));
    return index % 2 === 1 ? `<a href="${shown}">${shown}</a>` : shown;
  });
  return `<p style="margin:0 0 16px">${withBreaks(parts.join(''))}</p>`;
}

/** The email is 600 pixels wide, with 16 on each side. Some email programs obey only `width`. */
const MAX_PICTURE_WIDTH = 568;

const pictureHtml = ({ name, alt, width }: NamedPicture): string =>
  `<p style="margin:0 0 16px"><img src="cid:${name}" alt="${safe(alt)}" width="${Math.min(width, MAX_PICTURE_WIDTH)}" style="display:block;max-width:100%;height:auto"></p>`;

const pictureText = ({ alt }: NamedPicture): string => `Picture: ${alt}`;

const buttonHtml = (label: string, address: string): string =>
  `<p style="margin:24px 0"><a href="${safe(address)}" style="display:inline-block;padding:12px 24px;border-radius:6px;background-color:#1a56db;color:#ffffff;font-weight:bold;text-decoration:none">${safe(label)}</a></p>`;

const footerHtml = (footer: string, unsubscribeUrl: string): string =>
  `<p style="margin:32px 0 0;padding-top:16px;border-top:1px solid #888888;font-size:13px">${withBreaks(safe(footer))}<br><a href="${safe(unsubscribeUrl)}">Unsubscribe</a></p>`;

/**
 * Email programs ignore much of modern CSS, so the styles are on the elements. Only the button has
 * its own colors, so that an email program in dark mode can choose readable ones for the rest.
 */
const page = (title: string, blocks: string[]): string =>
  [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="color-scheme" content="light dark">',
    `<title>${safe(title)}</title>`,
    '</head>',
    '<body style="margin:0;padding:0">',
    // The fixed layout and the word breaks keep a long word from making the email wider.
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;margin:0 auto;table-layout:fixed">',
    '<tr>',
    '<td style="padding:24px 16px;font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.5;word-wrap:break-word;word-break:break-word">',
    ...blocks,
    '</td>',
    '</tr>',
    '</table>',
    '</body>',
    '</html>',
  ].join('\n');
