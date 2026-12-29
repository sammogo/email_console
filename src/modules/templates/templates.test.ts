import { describe, expect, it } from 'vitest';
import { fakeServices } from '../../adapters/fakes/fake-services.ts';
import type { TemplatePicture } from './pictures.ts';
import {
  changeTemplate,
  checkTemplate,
  copyName,
  copyTemplate,
  createTemplate,
  EMPTY_TEMPLATE,
  newTemplateId,
  type TemplateContent,
} from './templates.ts';

const spring: TemplateContent = {
  name: 'Spring news',
  subject: 'Hello {{firstName}}',
  heading: 'Spring is here',
  text: 'Hi {{firstName}},\n\nWe have news.',
  buttonLabel: 'See more',
  buttonUrl: 'https://example.com/spring',
  fallbacks: { firstName: 'there', lastName: '', fullName: 'friend' },
};
const NOW = new Date('2026-01-05T09:00:00.000Z');
const rose: TemplatePicture = {
  data: new Uint8Array([1]),
  type: 'image/jpeg',
  width: 1000,
  height: 750,
  alt: 'A rose',
  position: 'above',
};
const tulips: TemplatePicture = {
  ...rose,
  data: new Uint8Array([2]),
  alt: 'Red tulips',
  position: 'below',
};

describe('EC-016 AC-5: checking a template', () => {
  it('finds nothing wrong in a complete template, or without a heading and button', () => {
    expect(checkTemplate(spring)).toEqual([]);
    expect(checkTemplate({ ...spring, heading: '', buttonLabel: '', buttonUrl: '' })).toEqual([]);
  });

  it('names everything that a new template still needs', () => {
    expect(checkTemplate(EMPTY_TEMPLATE)).toEqual([
      { kind: 'empty', place: 'name' },
      { kind: 'empty', place: 'subject' },
      { kind: 'empty', place: 'text' },
    ]);
  });

  it.each(['name', 'subject', 'text'] as const)('does not accept only spaces as %s', (place) => {
    expect(checkTemplate({ ...spring, [place]: ' \n ' })).toEqual([{ kind: 'empty', place }]);
  });

  it.each(['subject', 'heading', 'text', 'buttonLabel'] as const)(
    'names an unknown and an unfinished field in the %s, each once',
    (place) => {
      const text = '{{nickname}} {{firstName {{nickname}} {lastName}';
      expect(checkTemplate({ ...spring, [place]: text })).toEqual([
        { kind: 'unknown', place, text: '{{nickname}}' },
        { kind: 'unfinished', place, text: '{{firstName' },
        { kind: 'unfinished', place, text: '{lastName}' },
      ]);
    },
  );

  it('names the same mistake in two places twice', () => {
    const content = { ...spring, subject: '{{nickname}}', text: '{{nickname}}' };
    expect(checkTemplate(content)).toEqual([
      { kind: 'unknown', place: 'subject', text: '{{nickname}}' },
      { kind: 'unknown', place: 'text', text: '{{nickname}}' },
    ]);
  });

  it.each([
    ['name', 100],
    ['subject', 150],
    ['heading', 150],
    ['text', 10_000],
    ['buttonLabel', 50],
  ] as const)('allows a %s of up to %i characters', (place, limit) => {
    // The spaces around it do not count.
    expect(checkTemplate({ ...spring, [place]: ` ${'a'.repeat(limit)} ` })).toEqual([]);
    expect(checkTemplate({ ...spring, [place]: 'a'.repeat(limit + 1) })).toEqual([
      { kind: 'too-long', place, limit },
    ]);
  });

  it.each(['firstName', 'lastName', 'fullName'] as const)(
    'allows up to 100 characters instead of a missing %s',
    (place) => {
      const withFallback = (text: string) => ({
        ...spring,
        fallbacks: { ...spring.fallbacks, [place]: text },
      });
      expect(checkTemplate(withFallback('a'.repeat(100)))).toEqual([]);
      expect(checkTemplate(withFallback('a'.repeat(101)))).toEqual([
        { kind: 'too-long', place, limit: 100 },
      ]);
    },
  );

  it.each(['firstName', 'lastName', 'fullName'] as const)(
    'refuses every field in the words for a missing %s, once',
    (place) => {
      const check = (text: string) =>
        checkTemplate({ ...spring, fallbacks: { ...spring.fallbacks, [place]: text } });
      const fields = ['{{nickname}}', '{{firstName}}', '{{ LASTNAME }}', '{{fullName}}'];
      for (const text of [...fields, '{firstName}', '{{firstName', 'a {{x}} b {{y}}']) {
        expect(check(text), text).toEqual([{ kind: 'field-in-fallback', place }]);
      }
      expect(check('dear { friend }')).toEqual([]);
    },
  );

  it('allows a button address of up to 2,000 characters', () => {
    const address = (length: number) => 'https://example.com/'.padEnd(length, 'a');
    expect(checkTemplate({ ...spring, buttonUrl: address(2000) })).toEqual([]);
    expect(checkTemplate({ ...spring, buttonUrl: address(2001) })).toEqual([
      { kind: 'too-long', place: 'buttonUrl', limit: 2000 },
    ]);
  });

  it.each([
    'http://example.com',
    'example.com',
    'javascript:alert(1)',
    'HTTPS://example.com',
    'https://',
    'https://example',
    'https://https://example.com',
    'https://exa mple.com',
    'https://example.com:port',
    'https://example.com:99999',
    'https://user:password@example.com',
    'https://example.com/"onclick',
    "https://example.com/'x",
    'https://example.com/<b>',
    'https://example.com/{{firstName}}',
  ])('refuses the button address "%s"', (buttonUrl) => {
    expect(checkTemplate({ ...spring, buttonUrl })).toEqual([{ kind: 'invalid-address' }]);
  });

  it.each([
    'https://example.com',
    'https://example.com/',
    'https://shop.example.com:8443/a-b?c=1&d=%20#e',
    'https://example.com:443',
    'https://example.com?item=1',
    'https://example.com#sale',
    'https://example.com/a:b@c,(d)[1]',
    'https://example.com/?next=https://shop.example.com:8443/',
    'https://bücher.example.com/ä',
  ])('accepts the button address "%s"', (buttonUrl) => {
    expect(checkTemplate({ ...spring, buttonUrl })).toEqual([]);
  });

  it('refuses a button label without an address, and an address without a label', () => {
    expect(checkTemplate({ ...spring, buttonUrl: ' ' })).toEqual([{ kind: 'no-button-address' }]);
    expect(checkTemplate({ ...spring, buttonLabel: ' ' })).toEqual([{ kind: 'no-button-label' }]);
  });
});

describe('EC-016: saving', () => {
  it('AC-1: creates a template with the time', async () => {
    const services = fakeServices();
    const template = { ...spring, id: 'one', updatedAt: NOW };
    expect(await createTemplate(services, 'one', spring)).toEqual({ status: 'saved', template });
    expect(await services.templates.get('one')).toEqual(template);
  });

  it('AC-5: saves nothing when there is a problem', async () => {
    const services = fakeServices();
    const problems = [{ kind: 'empty', place: 'name' }];
    const nameless = { ...spring, name: '' };
    expect(await createTemplate(services, 'one', nameless)).toEqual({
      status: 'refused',
      problems,
    });
    expect(await services.templates.list()).toEqual([]);
    await createTemplate(services, 'one', spring);
    expect(await changeTemplate(services, 'one', nameless, [])).toEqual({
      status: 'refused',
      problems,
    });
    expect(await services.templates.get('one')).toMatchObject(spring);
  });

  it('makes one line of everything except the text, and keeps the paragraphs', async () => {
    const services = fakeServices();
    await createTemplate(services, 'one', {
      name: ' Spring\nnews ',
      subject: 'Hello\r\nyou ',
      heading: ' Spring\u2028is here',
      // Word separates lines with a vertical tab.
      text: '\r\n Hi,\r\n\r\nOne\vTwo\u2028Three\rFour \n',
      buttonLabel: 'See\nmore',
      buttonUrl: ' https://example.com ',
      fallbacks: { firstName: ' you ', lastName: ' ', fullName: 'my\nfriend' },
    });
    expect(await services.templates.get('one')).toEqual({
      id: 'one',
      updatedAt: NOW,
      name: 'Spring news',
      subject: 'Hello you',
      heading: 'Spring is here',
      text: 'Hi,\n\nOne\nTwo\nThree\nFour',
      buttonLabel: 'See more',
      buttonUrl: 'https://example.com',
      fallbacks: { firstName: 'you', lastName: '', fullName: 'my friend' },
    });
  });

  it('makes one template when saving is repeated after a lost reply', async () => {
    const services = fakeServices();
    const id = newTemplateId(services.randomBytes);
    expect(id).toBe('01'.repeat(16));
    await createTemplate(services, id, spring);
    await createTemplate(services, id, { ...spring, subject: 'Changed' });
    expect(await services.templates.list()).toEqual([
      { ...spring, id, subject: 'Changed', updatedAt: NOW },
    ]);
  });

  it('lets the last of two devices win', async () => {
    const services = fakeServices();
    await createTemplate(services, 'one', spring);
    services.clock.advanceMinutes(1);
    await changeTemplate(services, 'one', { ...spring, subject: 'First device' }, []);
    services.clock.advanceMinutes(1);
    await changeTemplate(services, 'one', { ...spring, text: 'Second device' }, []);
    expect(await services.templates.get('one')).toEqual({
      ...spring,
      id: 'one',
      text: 'Second device',
      updatedAt: new Date('2026-01-05T09:02:00.000Z'),
    });
  });

  it('does not bring back a deleted template', async () => {
    const services = fakeServices();
    await createTemplate(services, 'one', spring);
    await services.templates.remove('one');
    expect(await changeTemplate(services, 'one', spring, [rose])).toEqual({ status: 'missing' });
    expect(await services.templates.list()).toEqual([]);
  });
});

describe('EC-016 AC-2: copying', () => {
  it('copies the newest content, and leaves the original alone', async () => {
    const services = fakeServices();
    await createTemplate(services, 'one', spring);
    const original = await services.templates.get('one');
    services.clock.advanceMinutes(1);
    const copy = await copyTemplate(services, 'one', 'two');
    expect(copy).toEqual({
      ...spring,
      id: 'two',
      name: 'Spring news (copy)',
      updatedAt: new Date('2026-01-05T09:01:00.000Z'),
    });
    await changeTemplate(services, 'two', { ...spring, name: copy!.name, text: 'Changed' }, []);
    expect(await services.templates.get('one')).toEqual(original);
  });

  it('makes one copy, with the same name, when it is repeated after a lost reply', async () => {
    const services = fakeServices();
    await createTemplate(services, 'one', spring);
    const copy = await copyTemplate(services, 'one', 'two');
    expect(await copyTemplate(services, 'one', 'two')).toEqual(copy);
    expect(await services.templates.list()).toHaveLength(2);
  });

  it('copies nothing when the template was deleted', async () => {
    const services = fakeServices();
    expect(await copyTemplate(services, 'one', 'two')).toBeUndefined();
    expect(await services.templates.list()).toEqual([]);
  });

  it.each([
    ['Spring news', [], 'Spring news (copy)'],
    ['Spring news', ['Spring news (copy)'], 'Spring news (copy 2)'],
    ['Spring news (copy)', ['Spring news (copy)'], 'Spring news (copy 2)'],
    [
      'Spring news (copy 2)',
      ['Spring news (copy)', 'Spring news (copy 2)'],
      'Spring news (copy 3)',
    ],
    ['Spring (copy) news', [], 'Spring (copy) news (copy)'],
    ['a'.repeat(100), [], `${'a'.repeat(93)} (copy)`],
    ['a'.repeat(100), [`${'a'.repeat(93)} (copy)`], `${'a'.repeat(91)} (copy 2)`],
    // It leaves no space at the cut, and no half of an emoji.
    [`${'a'.repeat(92)} ${'b'.repeat(7)}`, [], `${'a'.repeat(92)} (copy)`],
    [`${'a'.repeat(92)}🌷${'b'.repeat(6)}`, [], `${'a'.repeat(92)} (copy)`],
  ])('calls a copy of "%s" next to %j "%s"', (name, taken, expected) => {
    expect(copyName(name, taken)).toBe(expected);
  });
});

it('the fake store counts reads, and refuses everything without a connection', async () => {
  const services = fakeServices();
  const { templates } = services;
  await createTemplate(services, 'one', spring);
  await createTemplate(services, 'two', spring);
  await templates.get('one');
  await templates.list();
  expect(templates.reads).toBe(3);

  templates.offline = true;
  const offline = { code: 'unavailable' };
  await expect(templates.get('one')).rejects.toMatchObject(offline);
  await expect(templates.list()).rejects.toMatchObject(offline);
  await expect(templates.remove('one')).rejects.toMatchObject(offline);
  await expect(createTemplate(services, 'one', spring)).rejects.toMatchObject(offline);
  await expect(changeTemplate(services, 'one', spring, [])).rejects.toMatchObject(offline);
});

describe('EC-040: the pictures of a template', () => {
  const start = async (...pictures: TemplatePicture[]) => {
    const services = fakeServices();
    await createTemplate(services, 'one', spring, pictures);
    return services;
  };
  const pictures = async ({ templates }: ReturnType<typeof fakeServices>, id = 'one') =>
    (await templates.getWithPictures(id))?.pictures;

  it('AC-1: saves them in their order, with a description of one line', async () => {
    const services = await start(tulips, { ...rose, alt: ' A\nrose ' });
    expect(await pictures(services)).toEqual([tulips, rose]);
  });

  it('AC-4: refuses pictures without a good description, and saves nothing', async () => {
    const services = await start(rose);
    const wrong = [
      { ...rose, alt: ' ' },
      { ...tulips, alt: 'For {{firstName}}' },
      { ...rose, alt: 'a'.repeat(201) },
    ];
    const problems = [
      { kind: 'no-description', picture: 1 },
      { kind: 'field-in-description', picture: 2 },
      { kind: 'long-description', picture: 3 },
    ];
    const changed = { ...spring, text: 'Changed' };
    const result = { status: 'refused', problems };
    expect(await changeTemplate(services, 'one', changed, wrong)).toEqual(result);
    expect(await services.templates.getWithPictures('one')).toMatchObject({
      template: spring,
      pictures: [rose],
    });
  });

  it('AC-5: a copy has its own pictures, also after the original was deleted', async () => {
    const services = await start(rose, tulips);
    await copyTemplate(services, 'one', 'two');
    await copyTemplate(services, 'one', 'two');
    await services.templates.remove('one');
    expect(await pictures(services, 'two')).toEqual([rose, tulips]);
    expect(await services.templates.list()).toHaveLength(1);
  });

  it('AC-6: a removed picture is deleted by the save, and all of them with the template', async () => {
    const services = await start(rose, tulips);
    await changeTemplate(services, 'one', spring, [tulips]);
    expect(await pictures(services)).toEqual([tulips]);
    await services.templates.remove('one');
    expect(await pictures(services)).toBeUndefined();
    await createTemplate(services, 'one', spring);
    expect(await pictures(services)).toEqual([]);
  });

  it('a failed save changes neither the text nor the pictures', async () => {
    const services = await start(rose);
    services.templates.offline = true;
    const save = changeTemplate(services, 'one', { ...spring, text: 'Changed' }, [tulips]);
    await expect(save).rejects.toMatchObject({ code: 'unavailable' });
    services.templates.offline = false;
    expect(await services.templates.getWithPictures('one')).toMatchObject({
      template: spring,
      pictures: [rose],
    });
  });

  it('the list reads no pictures', async () => {
    const services = await start(rose, tulips);
    await services.templates.list();
    expect([services.templates.reads, services.templates.pictureReads]).toEqual([1, 0]);
    await pictures(services);
    expect(services.templates.pictureReads).toBe(2);
  });
});
