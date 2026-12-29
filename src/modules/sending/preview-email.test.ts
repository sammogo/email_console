import { describe, expect, it } from 'vitest';
import type { TemplatePicture } from '../templates/pictures.ts';
import { buildEmail, type EmailParts } from './build-email.ts';
import { EXAMPLE_CUSTOMER, previewEmail } from './preview-email.ts';

const parts: EmailParts = {
  template: {
    subject: 'Hello {{firstName}}',
    heading: '',
    text: 'Hi {{firstName}}, see https://example.com/sale',
    buttonLabel: 'Shop now',
    buttonUrl: 'https://example.com/shop',
    fallbacks: { firstName: 'there', lastName: '', fullName: 'there' },
  },
  pictures: [],
  customer: { email: 'ana@example.com', firstName: 'Ana', lastName: 'Lopez', linkCode: 'secret1' },
  details: {
    name: 'Example Shop',
    address: '1 Main Street',
    email: 'shop@example.com',
    phone: '555-0100',
  },
  siteAddress: 'https://shop.example.com',
};
const builtHtml = (changed: EmailParts) => {
  const result = buildEmail(changed);
  return result.status === 'built' ? result.email.html : JSON.stringify(result.problems);
};
/** What the frame gets instead of the real email. */
const inert = (html: string) =>
  html
    .replace('</head>', '<style>a{color:LinkText;text-decoration:underline}</style>\n</head>')
    .replace(/<a href="[^"]*"/g, '<a role="link" aria-disabled="true"');

describe('EC-018: a complete email', () => {
  it('AC-1, AC-3: is the email from buildEmail(), with links that lead nowhere', () => {
    const { email, problems } = previewEmail(parts);
    expect(problems).toEqual([]);
    expect(email).toMatchObject({
      to: 'ana@example.com',
      senderName: 'Example Shop',
      subject: 'Hello Ana',
    });
    expect(email.html).toBe(inert(builtHtml(parts)));
    expect(email.html).toContain('Hi Ana, see ');
    expect(email.html.match(/<a role="link" aria-disabled="true"/g)).toHaveLength(3);
  });

  it('AC-5: has no address to follow and not the secret code of the customer', () => {
    const { email } = previewEmail(parts);
    expect(email.html).not.toContain('href');
    expect(JSON.stringify(email)).not.toContain('secret1');
    expect(email.text).toContain('Unsubscribe: https://shop.example.com/unsubscribe#preview');
  });

  it('AC-5: shows a link that is typed as HTML as text', () => {
    const text = '<a href="javascript:alert(1)">x</a><script>alert(1)</script>';
    const { email } = previewEmail({ ...parts, template: { ...parts.template, text } });
    expect(email.html).toContain(
      '&lt;a href=&quot;javascript:alert(1)&quot;&gt;x&lt;/a&gt;&lt;script&gt;alert(1)&lt;/script&gt;',
    );
    expect(email.html).not.toContain('<script');
  });

  it('works for the made-up customer', () => {
    const { email, problems } = previewEmail({ ...parts, customer: EXAMPLE_CUSTOMER });
    expect(problems).toEqual([]);
    expect(email).toMatchObject({ to: 'ana@example.com', subject: 'Hello Ana' });
    expect(EXAMPLE_CUSTOMER).toMatchObject({ firstName: 'Ana', lastName: 'Example' });
  });
});

describe('EC-041: pictures', () => {
  const rose: TemplatePicture = {
    data: new Uint8Array([1]),
    type: 'image/jpeg',
    width: 100,
    height: 50,
    alt: 'A rose',
    position: 'above',
  };
  const descriptions = (html: string) =>
    [...html.matchAll(/<img src="cid:(\w+)" alt="([^"]*)"/g)].map(([, name, alt]) => [name, alt]);

  it('has the pictures of the real email', () => {
    const { email, problems } = previewEmail({ ...parts, pictures: [rose] });
    expect(problems).toEqual([]);
    expect(descriptions(email.html)).toEqual([['picture1', 'A rose']]);
    expect(email.pictures).toEqual([{ name: 'picture1', type: 'image/jpeg', data: rose.data }]);
  });

  it('leaves out missing pictures, marks wrong descriptions, and names every problem', () => {
    const last = { ...rose, data: new Uint8Array([2]) };
    const { email, problems } = previewEmail({
      ...parts,
      pictures: [
        { ...rose, alt: '\u0001' },
        undefined,
        { ...rose, data: new Uint8Array() },
        { ...rose, alt: 'a'.repeat(201) },
        { ...rose, alt: '{{firstName}}' },
        last,
      ],
    });
    expect(problems).toEqual([
      { kind: 'no-description', picture: 1 },
      { kind: 'missing-picture', picture: 2 },
      { kind: 'missing-picture', picture: 3 },
      { kind: 'long-description', picture: 4 },
      { kind: 'field-in-description', picture: 5 },
    ]);
    expect(descriptions(email.html)).toEqual([
      ['picture1', '[Description]'],
      ['picture2', '[Description]'],
      ['picture3', '[Description]'],
      ['picture4', 'A rose'],
    ]);
    expect(email.pictures?.at(-1)).toEqual({
      name: 'picture4',
      type: 'image/jpeg',
      data: last.data,
    });
  });
});

describe('EC-018: an email that cannot be sent', () => {
  it('AC-4: marks the missing business details and keeps the others', () => {
    const { email, problems } = previewEmail({
      ...parts,
      details: { name: ' ', address: '', email: '', phone: '' },
    });
    expect(problems).toEqual([
      { kind: 'incomplete-details', missing: ['name', 'address', 'contact'] },
    ]);
    expect(email.senderName).toBe('[Business name]');
    expect(email.html).toContain(
      '[Business name]<br>[Mailing address]<br>[Email address or phone number]<br>',
    );

    const partly = previewEmail({ ...parts, details: { ...parts.details, address: '' } });
    expect(partly.problems).toEqual([{ kind: 'incomplete-details', missing: ['address'] }]);
    expect(partly.email.html).toContain(
      'Example Shop<br>[Mailing address]<br>shop@example.com<br>555-0100<br>',
    );
  });

  it('marks a missing subject and text, and leaves out a button that cannot work', () => {
    const { email, problems } = previewEmail({
      ...parts,
      template: { ...parts.template, subject: '', text: ' ', buttonUrl: 'javascript:alert(1)' },
    });
    expect(problems).toEqual([
      { kind: 'empty', place: 'subject' },
      { kind: 'empty', place: 'text' },
      { kind: 'invalid-button-address' },
    ]);
    expect(email.subject).toBe('[Subject]');
    expect(email.html).toContain('>[Text]</p>');
    expect(email.html).not.toContain('Shop now');
    expect(email.html).not.toContain('javascript');
  });

  it('keeps the site address when only the link code is damaged', () => {
    const { email, problems } = previewEmail({
      ...parts,
      customer: { ...parts.customer, linkCode: 'not a code' },
    });
    expect(problems).toEqual([{ kind: 'invalid-link-code' }]);
    expect(email.to).toBe('ana@example.com');
    expect(email.text).toContain('Unsubscribe: https://shop.example.com/unsubscribe#preview');
  });

  it('names a damaged customer and a wrong site address, and still shows the text', () => {
    const { email, problems } = previewEmail({
      ...parts,
      customer: { ...parts.customer, email: 'ana', linkCode: '' },
      siteAddress: 'http://192.0.2.1',
    });
    expect(problems).toEqual([
      { kind: 'invalid-recipient' },
      { kind: 'invalid-link-code' },
      { kind: 'invalid-site-address' },
    ]);
    expect(email.to).toBe('customer@example.com');
    expect(email.text).toContain('Hi Ana, see ');
    expect(email.text).toContain('Unsubscribe: https://example.com/unsubscribe#preview');
  });
});
