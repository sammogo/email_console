// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeError } from '../adapters/fakes/fake-error.ts';
import { fakeServices } from '../adapters/fakes/fake-services.ts';
import {
  createTemplate,
  EMPTY_TEMPLATE,
  type TemplateContent,
} from '../modules/templates/templates.ts';
import { EditTemplatePage, NewTemplatePage } from './TemplatePage.tsx';

beforeEach(() => window.history.replaceState(null, '', '/#/templates/open'));
afterEach(cleanup);

const LABELS = [
  'Template name',
  'Subject',
  'Heading (optional)',
  'Text',
  'If the first name is missing',
  'If the last name is missing',
  'If the full name is missing',
  'Button label (optional)',
  'Button address (optional)',
];
const spring: TemplateContent = {
  name: 'Spring news',
  subject: 'Hello',
  heading: 'Spring is here',
  text: 'Hi you, welcome',
  buttonLabel: 'See more',
  buttonUrl: 'https://example.com/spring',
  fallbacks: { firstName: 'there', lastName: '', fullName: 'friend' },
};
const NEW_ID = '01'.repeat(16);

const openNew = () => {
  const services = fakeServices();
  render(<NewTemplatePage services={services} account="owner@example.com" />);
  return services;
};
const openSpring = async () => {
  const services = fakeServices();
  await createTemplate(services, 'one', spring);
  render(<EditTemplatePage services={services} account="owner@example.com" id="one" />);
  await screen.findByRole('button', { name: 'Save' });
  return services;
};
const field = (name: string) => screen.getByRole<HTMLTextAreaElement>('textbox', { name });
const values = () => LABELS.map((label) => field(label).value);
const type = (label: string, text: string) => userEvent.type(field(label), text);
const press = (name: string) => userEvent.click(screen.getByRole('button', { name }));
const problems = () =>
  within(screen.getByRole('alert'))
    .getAllByRole('listitem')
    .map(({ textContent }) => textContent);

describe('EC-016: saving', () => {
  it('AC-1: saves a new template and returns to the list', async () => {
    const services = openNew();
    expect(values()).toEqual(['', '', '', '', 'there', '', 'there', '', '']);
    await type('Template name', 'Spring news');
    await type('Subject', 'Hello');
    await type('Text', 'Hi,{Enter}{Enter}Welcome');
    await type('If the last name is missing', 'friend');
    await press('Save');
    expect(window.location.hash).toBe('#/templates');
    const saved = await services.templates.list();
    expect(saved).toEqual([
      {
        ...EMPTY_TEMPLATE,
        id: NEW_ID,
        updatedAt: services.clock.now(),
        name: 'Spring news',
        subject: 'Hello',
        text: 'Hi,\n\nWelcome',
        fallbacks: { firstName: 'there', lastName: 'friend', fullName: 'there' },
      },
    ]);
  });

  it('AC-1: shows the saved content and changes the same template', async () => {
    const services = await openSpring();
    expect(values()).toEqual([
      'Spring news',
      'Hello',
      'Spring is here',
      'Hi you, welcome',
      'there',
      '',
      'friend',
      'See more',
      'https://example.com/spring',
    ]);
    await type('Subject', ' again');
    await press('Save');
    expect(window.location.hash).toBe('#/templates');
    expect(await services.templates.list()).toEqual([
      { ...spring, id: 'one', subject: 'Hello again', updatedAt: services.clock.now() },
    ]);
  });

  it('makes one template when the reply to the first save was lost', async () => {
    const services = openNew();
    const { templates } = services;
    const realAdd = templates.add.bind(templates);
    vi.spyOn(templates, 'add').mockImplementationOnce(async (...content) => {
      await realAdd(...content);
      throw fakeError('unavailable');
    });
    await type('Template name', 'Spring news');
    await type('Subject', 'Hello');
    await type('Text', 'Hi');
    await press('Save');
    expect(screen.getByRole('alert').textContent).toContain('internet connection');
    expect(window.location.hash).toBe('#/templates/open');
    expect(field('Text').value).toBe('Hi');
    await type('Text', '!');
    await press('Save');
    expect((await templates.list()).map(({ id, text }) => [id, text])).toEqual([[NEW_ID, 'Hi!']]);
  });

  it('keeps the text of a template that was deleted meanwhile, and can save it as new', async () => {
    const services = await openSpring();
    await services.templates.remove('one');
    await type('Text', '!');
    await press('Save');
    expect(screen.getByRole('alert').textContent).toBe(
      'Nothing was saved, because this template was deleted on another device. What you typed is still here. You can save it as a new template.',
    );
    expect(await services.templates.list()).toEqual([]);
    expect(window.location.hash).toBe('#/templates/open');
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();

    await press('Save as a new template');
    expect(await services.templates.list()).toEqual([
      { ...spring, id: NEW_ID, text: 'Hi you, welcome!', updatedAt: services.clock.now() },
    ]);
    expect(window.location.hash).toBe('#/templates');
  });

  it('cannot be changed while it is being saved', async () => {
    const services = await openSpring();
    const saving = Promise.withResolvers<boolean>();
    const replace = vi.spyOn(services.templates, 'replace').mockReturnValue(saving.promise);
    await userEvent.dblClick(screen.getByRole('button', { name: 'Save' }));
    await press('First name');
    await type('Text', '!');
    await type('If the first name is missing', '!');
    expect(values()).toEqual(expect.arrayContaining(['Hi you, welcome', 'there']));
    await act(async () => {
      saving.resolve(true);
      await saving.promise;
    });
    expect(replace).toHaveBeenCalledOnce();
    expect(window.location.hash).toBe('#/templates');
  });

  it('does not go to the list when she left before the save was finished', async () => {
    const services = await openSpring();
    const saving = Promise.withResolvers<boolean>();
    vi.spyOn(services.templates, 'replace').mockReturnValue(saving.promise);
    await press('Save');
    cleanup();
    await act(async () => {
      saving.resolve(true);
      await saving.promise;
    });
    expect(window.location.hash).toBe('#/templates/open');
  });
});

describe('EC-016 AC-5: refusing', () => {
  it('names everything that is missing, and saves nothing', async () => {
    const services = openNew();
    await press('Save');
    expect(problems()).toEqual([
      'The template name is empty.',
      'The subject is empty.',
      'The text is empty.',
    ]);
    expect(await services.templates.list()).toEqual([]);
    expect(window.location.hash).toBe('#/templates/open');
    await type('Text', 'H');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  // userEvent.type() gives braces a special meaning, but pasting does not.
  const paste = async (label: string, text: string) => {
    await userEvent.clear(field(label));
    await userEvent.click(field(label));
    await userEvent.paste(text);
  };

  it('names an unknown field, an unfinished field and a text that is too long', async () => {
    await openSpring();
    await paste('Subject', 'a'.repeat(151));
    await paste('Heading (optional)', 'Hi {firstName}');
    await paste('Text', '{{nickname}} {{nickname}}');
    await press('Save');
    expect(problems()).toEqual([
      'The subject is too long. It can have up to 150 characters.',
      'The heading has the unfinished field "{firstName}". A field needs two braces on both sides, such as {{firstName}}.',
      'The text has the unknown field "{{nickname}}". Only {{firstName}}, {{lastName}} and {{fullName}} can be filled in.',
    ]);
  });

  it('names the place of a field in the words for a missing name, and saves nothing', async () => {
    const services = await openSpring();
    await paste('If the first name is missing', '{{nickname}}');
    await paste('If the last name is missing', '{{lastName}}');
    await paste('If the full name is missing', '{{firstName}}');
    await press('Save');
    expect(problems()).toEqual([
      'The text for a missing first name cannot contain a field such as {{firstName}}. Use ordinary words.',
      'The text for a missing last name cannot contain a field such as {{firstName}}. Use ordinary words.',
      'The text for a missing full name cannot contain a field such as {{firstName}}. Use ordinary words.',
    ]);
    expect(await services.templates.get('one')).toMatchObject(spring);
  });

  it.each([
    [
      'Button address (optional)',
      '',
      'The button has a label but no address. Fill in both, or leave both empty.',
    ],
    [
      'Button label (optional)',
      '',
      'The button has an address but no label. Fill in both, or leave both empty.',
    ],
    [
      'Button address (optional)',
      'http://example.com',
      'The button address must start with "https://" and cannot have spaces, quotes or braces. It should look like https://example.com/sale.',
    ],
  ])('names the problem when "%s" is "%s"', async (label, text, expected) => {
    await openSpring();
    await userEvent.clear(field(label));
    if (text) await paste(label, text);
    await press('Save');
    expect(problems()).toEqual([expected]);
  });
});

describe('EC-016 AC-4: inserting a name', () => {
  it.each([
    ['First name', '{{firstName}}'],
    ['Last name', '{{lastName}}'],
    ['Full name', '{{fullName}}'],
  ])('"%s" inserts %s at the cursor, which then stands after it', async (button, inserted) => {
    await openSpring();
    const box = field('Text');
    box.focus();
    box.setSelectionRange(3, 3);
    await press(button);
    expect(box.value).toBe(`Hi ${inserted}you, welcome`);
    expect(document.activeElement).toBe(box);
    const cursor = 3 + inserted.length;
    expect([box.selectionStart, box.selectionEnd]).toEqual([cursor, cursor]);
  });

  it('replaces a selection', async () => {
    await openSpring();
    const box = field('Text');
    box.focus();
    box.setSelectionRange(3, 6);
    await press('First name');
    expect(box.value).toBe('Hi {{firstName}}, welcome');
    expect([box.selectionStart, box.selectionEnd]).toEqual([16, 16]);
  });
});

describe('EC-016: opening', () => {
  it('explains that a template does not exist', async () => {
    render(<EditTemplatePage services={fakeServices()} account="owner@example.com" id="unknown" />);
    expect(await screen.findByText('This template does not exist.')).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
    const link = screen.getByRole('link', { name: 'Back to Templates' });
    expect(link.getAttribute('href')).toBe('#/templates');
  });

  it('can try again when the template could not be read', async () => {
    const services = fakeServices();
    await createTemplate(services, 'one', spring);
    services.templates.offline = true;
    render(<EditTemplatePage services={services} account="owner@example.com" id="one" />);
    expect((await screen.findByRole('alert')).textContent).toContain('internet connection');
    services.templates.offline = false;
    await press('Try again');
    expect((await screen.findByRole<HTMLInputElement>('textbox', { name: 'Subject' })).value).toBe(
      'Hello',
    );
  });
});
