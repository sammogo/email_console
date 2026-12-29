import { describe, expect, it, vi } from 'vitest';
import type { TemplatePicture } from '../templates/pictures.ts';
import { buildEmail, type EmailParts } from './build-email.ts';

const parts: EmailParts = {
  template: {
    subject: 'Hello {{firstName}}',
    heading: 'Spring for {{fullName}}',
    text: 'Hi {{firstName}},\n\nWe have news.',
    buttonLabel: 'A gift for {{firstName}}',
    buttonUrl: 'https://example.com/spring?a=1&b=2',
    fallbacks: { firstName: 'there', lastName: '', fullName: 'friend' },
  },
  pictures: [],
  customer: { email: 'ana@example.com', firstName: 'Ana', lastName: 'Lopez', linkCode: 'abc' },
  details: {
    name: 'Example Shop',
    address: '1 Main Street\nSpringfield',
    email: 'shop@example.com',
    phone: '555-0100',
  },
  siteAddress: 'https://shop.example.com',
};

const START = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>`;
const AFTER_TITLE = `</title>
</head>
<body style="margin:0;padding:0">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;margin:0 auto;table-layout:fixed">
<tr>
<td style="padding:24px 16px;font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.5;word-wrap:break-word;word-break:break-word">
`;
const FOOTER_HTML =
  '<p style="margin:32px 0 0;padding-top:16px;border-top:1px solid #888888;font-size:13px">Example Shop<br>1 Main Street<br>Springfield<br>shop@example.com<br>555-0100<br><a href="https://shop.example.com/unsubscribe#abc">Unsubscribe</a></p>';
const END = `
</td>
</tr>
</table>
</body>
</html>`;
const FOOTER_TEXT = `Example Shop
1 Main Street
Springfield
shop@example.com
555-0100
Unsubscribe: https://shop.example.com/unsubscribe#abc`;

const page = (title: string, content: string, footer = FOOTER_HTML) =>
  `${START}${title}${AFTER_TITLE}${content}\n${footer}${END}`;
const p = (content: string) => `<p style="margin:0 0 16px">${content}</p>`;
const link = (address: string) => `<a href="${address}">${address}</a>`;

interface Changes {
  template?: Partial<EmailParts['template']>;
  customer?: Partial<EmailParts['customer']>;
  details?: Partial<EmailParts['details']>;
  siteAddress?: string;
  pictures?: EmailParts['pictures'];
}
const change = ({ template, customer, details, siteAddress, pictures }: Changes): EmailParts => ({
  pictures: pictures ?? parts.pictures,
  template: { ...parts.template, ...template },
  customer: { ...parts.customer, ...customer },
  details: { ...parts.details, ...details },
  siteAddress: siteAddress ?? parts.siteAddress,
});

function built(changes: Changes = {}) {
  const result = buildEmail(change(changes));
  if (result.status === 'refused') throw new Error(JSON.stringify(result.problems));
  return result.email;
}

/** Only a subject and a text, so that the whole result stays short. */
const onlyText = (text: string, customer: Changes['customer'] = {}) =>
  built({
    template: { subject: 'News', heading: '', text, buttonLabel: '', buttonUrl: '' },
    customer,
  });

describe('EC-017 AC-1, AC-2, AC-3: the whole email', () => {
  it('has the filled-in texts, the button, the footer and the unsubscribe link', () => {
    expect(buildEmail(parts)).toEqual({
      status: 'built',
      email: {
        to: 'ana@example.com',
        senderName: 'Example Shop',
        subject: 'Hello Ana',
        html: page(
          'Hello Ana',
          [
            '<h1 style="margin:0 0 16px;font-size:24px;line-height:1.3">Spring for Ana Lopez</h1>',
            p('Hi Ana,'),
            p('We have news.'),
            '<p style="margin:24px 0"><a href="https://example.com/spring?a=1&amp;b=2" style="display:inline-block;padding:12px 24px;border-radius:6px;background-color:#1a56db;color:#ffffff;font-weight:bold;text-decoration:none">A gift for Ana</a></p>',
          ].join('\n'),
        ),
        text: `Spring for Ana Lopez

Hi Ana,

We have news.

A gift for Ana
https://example.com/spring?a=1&b=2

${FOOTER_TEXT}`,
      },
    });
  });

  it('leaves no space for an empty heading and button', () => {
    expect(onlyText('Hi')).toEqual({
      to: 'ana@example.com',
      senderName: 'Example Shop',
      subject: 'News',
      html: page('News', p('Hi')),
      text: `Hi\n\n${FOOTER_TEXT}`,
    });
    const template = { heading: ' {{lastName}} ', buttonLabel: ' {{lastName}} ', text: 'Hi' };
    const email = built({ template, customer: { lastName: '' } });
    expect(email.html).toBe(page('Hello Ana', p('Hi')));
    expect(email.text).toBe(`Hi\n\n${FOOTER_TEXT}`);
  });

  it('uses the fallbacks for a missing name and a neutral greeting', () => {
    const text = '{{firstName}}/{{fullName}}/{{lastName}}';
    const fallbacks = { firstName: 'you', lastName: 'x', fullName: 'friend' };
    const nameless = { firstName: ' \n ', lastName: '' };
    for (const customer of [nameless, { neutralGreeting: true as const }]) {
      const email = built({ template: { text, fallbacks }, customer });
      expect(email.subject).toBe('Hello you');
      expect(email.text).toContain('\n\nyou/friend/x\n\n');
    }
  });

  it.each([
    ['https://shop.example.com/', 'https://shop.example.com/unsubscribe#abc'],
    ['https://shop.example.com:8443', 'https://shop.example.com:8443/unsubscribe#abc'],
    ['http://127.0.0.1', 'http://127.0.0.1/unsubscribe#abc'],
    ['http://127.0.0.1:5173/', 'http://127.0.0.1:5173/unsubscribe#abc'],
  ])('AC-3: makes the unsubscribe link from the site address %s', (siteAddress, expected) => {
    const email = built({ siteAddress });
    expect(email.text.split('\n').pop()).toBe(`Unsubscribe: ${expected}`);
    expect(email.html.endsWith(`<br><a href="${expected}">Unsubscribe</a></p>${END}`)).toBe(true);
  });

  it('cleans the address of the customer', () => {
    expect(built({ customer: { email: ' Ana@Example.com ' } }).to).toBe('ana@example.com');
  });
});

describe('EC-017 AC-4: text stays text', () => {
  it('shows a name with HTML as text, everywhere and only made safe once', () => {
    const email = built({
      template: { text: '{{firstName}}', buttonLabel: '{{firstName}}' },
      customer: { firstName: '<b>Ana</b> & Co', lastName: '' },
    });
    const name = '&lt;b&gt;Ana&lt;/b&gt; &amp; Co';
    expect(email.html).toBe(
      page(
        `Hello ${name}`,
        [
          `<h1 style="margin:0 0 16px;font-size:24px;line-height:1.3">Spring for ${name}</h1>`,
          p(name),
          `<p style="margin:24px 0"><a href="https://example.com/spring?a=1&amp;b=2" style="display:inline-block;padding:12px 24px;border-radius:6px;background-color:#1a56db;color:#ffffff;font-weight:bold;text-decoration:none">${name}</a></p>`,
        ].join('\n'),
      ),
    );
    expect(email.subject).toBe('Hello <b>Ana</b> & Co');
    expect(email.text).toContain('\n\n<b>Ana</b> & Co\n\n');
  });

  it('makes the template, fallbacks and business details safe', () => {
    const email = built({
      template: {
        subject: 'News',
        heading: '',
        text: `<i>"A" & 'B'</i> &amp; {{lastName}}`,
        buttonLabel: '',
        buttonUrl: '',
        fallbacks: { firstName: '', lastName: '<u>"</u>', fullName: '' },
      },
      customer: { lastName: '' },
      details: { name: 'A & <B>', address: '"C"', email: '', phone: "'1'" },
    });
    expect(email.html).toBe(
      page(
        'News',
        p('&lt;i&gt;&quot;A&quot; &amp; &#39;B&#39;&lt;/i&gt; &amp;amp; &lt;u&gt;&quot;&lt;/u&gt;'),
        '<p style="margin:32px 0 0;padding-top:16px;border-top:1px solid #888888;font-size:13px">A &amp; &lt;B&gt;<br>&quot;C&quot;<br>&#39;1&#39;<br><a href="https://shop.example.com/unsubscribe#abc">Unsubscribe</a></p>',
      ),
    );
    expect(email.senderName).toBe('A & <B>');
  });

  it('does not fill in a field or replacement pattern inside a name', () => {
    const email = onlyText('{{firstName}}', { firstName: '{{lastName}} $& $1' });
    expect(email.text).toBe(`{{lastName}} $& $1\n\n${FOOTER_TEXT}`);
  });
});

describe('EC-017 AC-5: one line', () => {
  it.each(['\n', '\r', '\r\n', '\v', '\f', '\u0085', '\u2028', '\u2029', ' \n\n ', '\t', '\u0001'])(
    'replaces the break %j with one space',
    (lineBreak) => {
      const email = built({
        template: {
          subject: `${lineBreak}Big${lineBreak}news, {{firstName}}${lineBreak}`,
          heading: `Big${lineBreak}news`,
          text: '{{firstName}}',
          buttonLabel: `See${lineBreak}more`,
        },
        customer: { firstName: `Ana${lineBreak}Bcc: eve@example.com` },
        details: { name: `Example${lineBreak}Shop` },
      });
      expect(email.subject).toBe('Big news, Ana Bcc: eve@example.com');
      expect(email.senderName).toBe('Example Shop');
      expect(email.text).toBe(
        `Big news\n\nAna Bcc: eve@example.com\n\nSee more\nhttps://example.com/spring?a=1&b=2\n\n${FOOTER_TEXT}`,
      );
    },
  );

  it('keeps other spaces as they were typed', () => {
    expect(built({ template: { subject: 'Big  news\u00a0!' } }).subject).toBe('Big  news\u00a0!');
  });
});

describe('EC-017 AC-6: refusing', () => {
  const refused = (changes: Changes) => buildEmail(change(changes));

  it('names what is missing in the business details', () => {
    expect(refused({ details: { address: ' ', email: '', phone: '\u0001' } })).toEqual({
      status: 'refused',
      problems: [{ kind: 'incomplete-details', missing: ['address', 'contact'] }],
    });
  });

  it.each(['', ' ', 'a b', 'abc"', 'abc\n', '#abc', 'abc/', '<b>'])(
    'refuses the link code %j',
    (linkCode) => {
      expect(refused({ customer: { linkCode } })).toEqual({
        status: 'refused',
        problems: [{ kind: 'invalid-link-code' }],
      });
    },
  );

  it('accepts a real link code and the code of a test email', () => {
    for (const linkCode of ['0123456789abcdef0123456789abcdef', 'test', 'A1']) {
      expect(built({ customer: { linkCode } }).text.endsWith(`/unsubscribe#${linkCode}`)).toBe(
        true,
      );
    }
  });

  it.each([
    '',
    'shop.example.com',
    'http://shop.example.com',
    'http://127.0.0.1.example.com',
    'http://127.0.0.1@example.com',
    'http://127a0.0.1',
    'http://127.0a0.1',
    'http://127.0.0a1',
    'http://127.0.0.1:port',
    'http://127.0.0.1:123456',
    'http://localhost',
    'javascript:alert(1)',
    ' https://shop.example.com',
    'https://shop.example.com\n',
    'https://shop',
    'https://shop.example.com"',
    'https://shop.example.com/page',
    'https://shop.example.com//',
    'https://shop.example.com#',
    'https://user@shop.example.com',
  ])('refuses the site address %j', (siteAddress) => {
    expect(refused({ siteAddress })).toEqual({
      status: 'refused',
      problems: [{ kind: 'invalid-site-address' }],
    });
  });

  it.each([
    '',
    'http://example.com',
    'javascript:alert(1)',
    'https://example.com/"onclick',
    "https://example.com/'x",
    'https://example.com/a\nb',
    'https://example.com:port',
  ])('refuses the button address %j', (buttonUrl) => {
    expect(refused({ template: { buttonUrl } })).toEqual({
      status: 'refused',
      problems: [{ kind: 'invalid-button-address' }],
    });
  });

  it('refuses an unsafe button address even without a label', () => {
    const template = { buttonLabel: '', buttonUrl: 'javascript:alert(1)' };
    expect(refused({ template })).toEqual({
      status: 'refused',
      problems: [{ kind: 'invalid-button-address' }],
    });
  });

  it.each(['', 'ana', 'ana@example.com,eve@example.com', 'ana@example.com\nBcc: eve@example.com'])(
    'refuses the recipient %j',
    (email) => {
      expect(refused({ customer: { email } })).toEqual({
        status: 'refused',
        problems: [{ kind: 'invalid-recipient' }],
      });
    },
  );

  it('refuses a subject or text that is empty after filling in the names', () => {
    const template = { subject: '{{lastName}}', text: ' \n{{lastName}}\n ' };
    expect(refused({ template, customer: { lastName: '' } })).toEqual({
      status: 'refused',
      problems: [
        { kind: 'empty', place: 'subject' },
        { kind: 'empty', place: 'text' },
      ],
    });
  });

  it('names all problems at once', () => {
    expect(
      refused({
        template: { subject: '', text: '', buttonUrl: '' },
        customer: { email: '', linkCode: '' },
        details: { name: '' },
        siteAddress: '',
      }),
    ).toEqual({
      status: 'refused',
      problems: [
        { kind: 'incomplete-details', missing: ['name'] },
        { kind: 'invalid-recipient' },
        { kind: 'invalid-link-code' },
        { kind: 'invalid-site-address' },
        { kind: 'empty', place: 'subject' },
        { kind: 'empty', place: 'text' },
        { kind: 'invalid-button-address' },
      ],
    });
  });
});

describe('EC-017 AC-7: paragraphs and links', () => {
  /** Checks the whole email, and that the plain text stays as it was typed. */
  const expectText = (text: string, ...paragraphs: string[]) => {
    const email = onlyText(text);
    expect(email.html).toBe(page('News', paragraphs.map(p).join('\n')));
    expect(email.text).toBe(`${text}\n\n${FOOTER_TEXT}`);
  };

  it('makes two paragraphs and a link to exactly the address', () => {
    expectText(
      'We have news.\n\nSee https://example.com/sale',
      'We have news.',
      `See ${link('https://example.com/sale')}`,
    );
  });

  it('keeps single line breaks, and makes one gap of several blank lines', () => {
    const email = onlyText('\n\nOne\r\ntwo\u2028three\n \n\n\nFour\ffive\n');
    expect(email.html).toBe(page('News', `${p('One<br>two<br>three')}\n${p('Four five')}`));
    expect(email.text).toBe(`One\ntwo\nthree\n\nFour five\n\n${FOOTER_TEXT}`);
  });

  it.each([
    ['.', '.'],
    [',', ','],
    ['?!', '?!'],
    [';', ';'],
    [':', ':'],
    ['…', '…'],
    [')', ')'],
    ['].', '].'],
    ['.)', '.)'],
    ['(now', '(now'],
    ['"', '&quot;'],
    ["'s", '&#39;s'],
    ['”', '”'],
    ['’', '’'],
    ['»', '»'],
    ['>', '&gt;'],
    ['—now', '—now'],
    ['|', '|'],
    ['\u200b', '\u200b'],
    ['\nNext', '<br>Next'],
  ])('ends an address before %j', (after, html) => {
    expectText(`https://example.com/sale${after}`, `${link('https://example.com/sale')}${html}`);
  });

  it.each([
    'https://example.com',
    'http://example.com/sale',
    'Https://Example.com/Sale',
    'https://example.com/a.b,c;d:e!f?g=1#h',
    'https://example.com/rose_(plant)',
    'https://example.com/a[1]/b',
    'https://example.com/%20/~a-b/',
    'https://bücher.example.com/ä',
  ])('links the whole address %s', (address) => {
    expectText(`(${address}) ok`, `(${link(address)}) ok`);
  });

  it('makes an "&" in an address safe once in the link and in the text', () => {
    expectText(
      'https://example.com/?a=1&b=2&amp;c',
      link('https://example.com/?a=1&amp;b=2&amp;amp;c'),
    );
  });

  it('links two addresses', () => {
    expectText(
      'https://example.com/a, https://example.com/b.',
      `${link('https://example.com/a')}, ${link('https://example.com/b')}.`,
    );
  });

  it.each([
    'javascript:alert(1)',
    'ftp://example.com',
    'www.example.com',
    'https://',
    'https://...',
    'https:example.com',
  ])('does not link %s', (text) => {
    expectText(text, text);
  });

  it('does not link an address in a name or fallback', () => {
    const name = 'https://evil.example.com';
    const named = onlyText('Hi {{fullName}}!', { firstName: name, lastName: name });
    expect(named.html).toBe(page('News', p(`Hi ${name} ${name}!`)));
    const fallbacks = { firstName: name, lastName: name, fullName: name };
    const nameless = built({
      template: {
        ...{ subject: 'News', heading: '', buttonLabel: '', buttonUrl: '' },
        ...{ text: '{{firstName}} {{lastName}} {{fullName}}', fallbacks },
      },
      customer: { firstName: '', lastName: '' },
    });
    expect(nameless.html).toBe(page('News', p(`${name} ${name} ${name}`)));
  });

  it('does not let a name become a part of an address', () => {
    const email = onlyText(
      'https://example.com{{firstName}} https://{{firstName}} https://example.com/a {{firstName}}https://example.com/b',
      { firstName: '.evil.example.com' },
    );
    expect(email.html).toBe(
      page(
        'News',
        p(
          `https://example.com.evil.example.com https://.evil.example.com ${link('https://example.com/a')} .evil.example.com${link('https://example.com/b')}`,
        ),
      ),
    );
  });

  it('links an address next to an empty field, and closes the gap', () => {
    const email = onlyText('https://example.com/a {{lastName}}, hello', { lastName: '' });
    expect(email.html).toBe(page('News', p(`${link('https://example.com/a')}, hello`)));
  });

  it('keeps a very long word whole, because the styles let it break', () => {
    const word = 'a'.repeat(5000);
    expectText(word, word);
  });

  // A slow search would stop the whole sending run. These take a few milliseconds.
  it.each([
    ['.'.repeat(9900), ''],
    ['('.repeat(9900), ''],
    [`${'.'.repeat(9900)}{{firstName}}`, 'Ana'],
    [`${'(a)'.repeat(3300)}{{firstName}}`, 'Ana'],
    [`${'/https://a'.repeat(980)}{{firstName}}`, 'Ana'],
  ])('is fast for a difficult text of 10,000 characters (%#)', { timeout: 1000 }, (end, name) => {
    const email = onlyText(`https://a${end}`);
    const shown = `https://a${end.replace('{{firstName}}', name)}`;
    const html = name ? shown : `${link('https://a')}${end}`;
    expect(email.html).toBe(page('News', p(html)));
  });
});

describe('EC-041: pictures', () => {
  const rose: TemplatePicture = {
    data: new Uint8Array([1, 2, 3]),
    type: 'image/jpeg',
    width: 1000,
    height: 750,
    alt: 'A rose',
    position: 'above',
  };
  const tulips = { ...rose, data: new Uint8Array([4]), width: 300, alt: 'Red tulips' };
  const below = { position: 'below' as const };
  const image = (number: number, alt: string, width = 568) =>
    `<p style="margin:0 0 16px"><img src="cid:picture${number}" alt="${alt}" width="${width}" style="display:block;max-width:100%;height:auto"></p>`;
  const template = { subject: 'News', heading: '', text: 'Hi', buttonLabel: '', buttonUrl: '' };
  type Several = (TemplatePicture | undefined)[];
  const withPictures = (...pictures: Several) => built({ template, pictures });
  const refused = (...pictures: Several) => buildEmail(change({ template, pictures }));

  it('AC-1, AC-3: shows and carries two pictures, above and below the text', () => {
    expect(withPictures({ ...tulips, ...below }, rose)).toEqual({
      to: 'ana@example.com',
      senderName: 'Example Shop',
      subject: 'News',
      html: page('News', [image(2, 'A rose'), p('Hi'), image(1, 'Red tulips', 300)].join('\n')),
      text: `Picture: A rose\n\nHi\n\nPicture: Red tulips\n\n${FOOTER_TEXT}`,
      pictures: [
        { name: 'picture1', type: 'image/jpeg', data: new Uint8Array([4]) },
        { name: 'picture2', type: 'image/jpeg', data: new Uint8Array([1, 2, 3]) },
      ],
    });
  });

  it.each(['above', 'below'] as const)(
    'AC-1: keeps the order %s the text, between the heading and the button',
    (position) => {
      const email = built({
        pictures: [
          { ...rose, position },
          { ...tulips, position },
        ],
      });
      const texts = ['We have news.', 'Picture: A rose', 'Picture: Red tulips'];
      const marks = ['We have news.', 'cid:picture1', 'cid:picture2'];
      const inOrder = ([text, ...both]: string[]) => [
        'Spring for Ana Lopez',
        ...(position === 'above' ? [...both, text!] : [text!, ...both]),
        'A gift for Ana',
        'Example Shop',
      ];
      const sorted = (whole: string, found: string[]) =>
        found.toSorted((a, b) => whole.indexOf(a) - whole.indexOf(b));
      for (const mark of marks) expect(email.html).toContain(mark);
      for (const text of texts) expect(email.text).toContain(text);
      expect(sorted(email.html, inOrder(marks))).toEqual(inOrder(marks));
      expect(sorted(email.text, inOrder(texts))).toEqual(inOrder(texts));
    },
  );

  it('AC-2: keeps quotes and brackets in a description as text', () => {
    const email = withPictures({ ...rose, alt: '"Rose" <cream>' });
    expect(email.html).toBe(
      page('News', `${image(1, '&quot;Rose&quot; &lt;cream&gt;')}\n${p('Hi')}`),
    );
    expect(email.text).toBe(`Picture: "Rose" <cream>\n\nHi\n\n${FOOTER_TEXT}`);
  });

  it('makes one line of a description', () => {
    const email = withPictures({ ...rose, alt: ' A\u0001\r\nrose ' });
    expect(email.html).toContain('alt="A rose"');
    expect(email.text).toContain('Picture: A rose\n\n');
  });

  it('AC-4: refuses a missing or empty picture and names it', () => {
    expect(refused(rose, undefined, { ...rose, data: new Uint8Array() })).toEqual({
      status: 'refused',
      problems: [
        { kind: 'missing-picture', picture: 2 },
        { kind: 'missing-picture', picture: 3 },
      ],
    });
  });

  it.each([
    ['', 'no-description'],
    [' \u0001 ', 'no-description'],
    ['a'.repeat(201), 'long-description'],
    ['For {{firstName}}', 'field-in-description'],
    ['For {{nickname}}', 'field-in-description'],
    ['For {{firstName', 'field-in-description'],
    ['For {{', 'field-in-description'],
  ])('refuses the description %j, so that no customer reads a raw field', (alt, kind) => {
    expect(refused(rose, { ...rose, alt })).toEqual({
      status: 'refused',
      problems: [{ kind, picture: 2 }],
    });
  });

  it('AC-5: adds nothing without pictures', () => {
    // The tests of EC-017 compare the whole result without pictures.
    expect(Object.keys(built())).toEqual(['to', 'senderName', 'subject', 'html', 'text']);
  });

  it('refuses an email with only pictures', () => {
    expect(buildEmail(change({ template: { ...template, text: '' }, pictures: [rose] }))).toEqual({
      status: 'refused',
      problems: [{ kind: 'empty', place: 'text' }],
    });
  });
});

describe('EC-017: attempts to break the email', () => {
  it('AC-2: keeps the footer last when the texts try to close or hide the page', () => {
    const attack = '</p></td></tr></table></body></html><!-- <style>p{display:none}</style>';
    const escaped =
      '&lt;/p&gt;&lt;/td&gt;&lt;/tr&gt;&lt;/table&gt;&lt;/body&gt;&lt;/html&gt;&lt;!-- &lt;style&gt;p{display:none}&lt;/style&gt;';
    const email = onlyText('{{firstName}}', { firstName: attack });
    expect(email.html).toBe(page('News', p(escaped)));
    expect(email.text).toBe(`${attack}\n\n${FOOTER_TEXT}`);
  });

  it('AC-5: leaves no control character in the subject, sender name or texts', () => {
    const controls = Array.from({ length: 0xa0 }, (_, code) => String.fromCharCode(code)).filter(
      (character) => /\p{Cc}/u.test(character),
    );
    expect(controls).toHaveLength(65);
    for (const control of controls) {
      const email = built({
        template: { subject: `a${control}{{firstName}}`, heading: '', text: `a${control}b` },
        customer: { firstName: `b${control}c` },
        details: { name: `a${control}b` },
      });
      expect(email.subject).toBe('a b c');
      expect(email.senderName).toBe('a b');
      expect(email.text.startsWith(/[\n\v\r]/.test(control) ? 'a\nb\n\n' : 'a b\n\n')).toBe(true);
    }
  });

  it.each([
    'https://shop.example.com@evil.example',
    'https://shop.example.com:443@evil.example',
    'http://127.0.0.1:80@evil.example',
    'https://shop.example.com ',
    'https:// shop.example.com',
    'https://shop.example.com\r\n',
    'https://shop.example.com\u2028',
    'https://shop.example.com\\',
    'https://shop.example.com?',
    'https://shop..example.com',
  ])('AC-6: refuses the site address %j', (siteAddress) => {
    expect(buildEmail(change({ siteAddress }))).toEqual({
      status: 'refused',
      problems: [{ kind: 'invalid-site-address' }],
    });
  });

  // One "&" in a web address needs 10 bytes, and one "“" needs 3 bytes.
  it.each<[string, string]>([
    ['quotes', '"'],
    ['paragraphs of one quote', '"\n\n'],
    ['short web addresses', 'http://a&&&& '],
    ['paragraphs with a web address', 'http://a&&\n\n'],
    ['letters of 3 bytes', '“'],
    ['one long web address', '&'],
  ])('EC-044: the largest template stays below 200 KB with %s', (name, repeated) => {
    const start = name === 'one long web address' ? 'http://a' : '';
    const picture: TemplatePicture = {
      ...{ data: new Uint8Array([1]), type: 'image/jpeg', width: 1000, height: 1 },
      ...{ alt: '"'.repeat(200), position: 'above' },
    };
    const { html, text } = built({
      template: {
        subject: '"'.repeat(150),
        heading: '"'.repeat(150),
        text: (start + repeated.repeat(10_000)).slice(0, 9_967) + '\n{{firstName}} {{lastName}}',
        buttonLabel: '"'.repeat(50),
        buttonUrl: `https://a.example/${'&'.repeat(1_982)}`,
      },
      pictures: [picture, picture, picture],
      customer: { firstName: '"'.repeat(100), lastName: '"'.repeat(100) },
      details: {
        name: '"'.repeat(100),
        address: '"'.repeat(500),
        email: `${'&'.repeat(64)}@example.com`,
        phone: '"'.repeat(50),
      },
    });
    const bytes = (part: string) => new TextEncoder().encode(part).length;
    // Together, although Google only says "the body".
    expect(bytes(html) + bytes(text)).toBeLessThan(200_000);
  });

  it('works without URL, which Apps Script does not have', () => {
    const expected = buildEmail(parts);
    vi.stubGlobal('URL', undefined);
    const result = buildEmail(parts);
    vi.unstubAllGlobals();
    expect(result.status).toBe('built');
    expect(result).toEqual(expected);
  });
});
