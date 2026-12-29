// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeError } from '../adapters/fakes/fake-error.ts';
import { fakeServices } from '../adapters/fakes/fake-services.ts';
import { newCounts } from '../modules/campaigns/counts.ts';
import { createDraft, EMPTY_DRAFT, type DraftContent } from '../modules/campaigns/drafts.ts';
import { STARTER_TEMPLATES } from '../modules/templates/starter-templates.ts';
import { createTemplate, EMPTY_TEMPLATE } from '../modules/templates/templates.ts';
import { Panel } from './Panel.tsx';

const scroll = vi.fn();
beforeEach(() => {
  window.history.replaceState(null, '', '/');
  scroll.mockClear();
  // jsdom has no screen to scroll.
  Element.prototype.scrollIntoView = scroll;
});
afterEach(cleanup);

type Fakes = ReturnType<typeof fakeServices>;

const OWNER = 'owner@example.com';
const DRAFT = 'd'.repeat(32);
const CAMPAIGN = `#/campaigns/${DRAFT}`;
const CHOICE = `${CAMPAIGN}/new-template`;
const EMPTY = `${CHOICE}/empty`;
const hello = { ...EMPTY_TEMPLATE, name: 'News', subject: 'Hello', text: 'Hi' };
const may: DraftContent = {
  name: 'May sale',
  templateId: 'old',
  audience: { ...EMPTY_DRAFT.audience, customerIds: ['ana', 'bea'], linkCodes: ['1', '2'] },
};

/** Two customers, one template, and a draft that uses all of them. */
const setUp = async () => {
  const services = fakeServices();
  for (const [index, id] of may.audience.customerIds.entries()) {
    await services.customers.add({
      id,
      email: `${id}@example.com`,
      firstName: id,
      lastName: '',
      linkCode: may.audience.linkCodes[index]!,
      createdAt: services.clock.now(),
    });
  }
  await createTemplate(services, 'old', { ...hello, name: 'Old news' });
  await createDraft(services, { id: DRAFT, createdBy: OWNER }, may);
  return services;
};
const open = (hash: string, services: Fakes) => {
  window.history.replaceState(null, '', `/${hash}`);
  render(<Panel address={OWNER} services={services} />);
};
const goTo = (hash: string) =>
  act(() => {
    window.history.replaceState(null, '', `/${hash}`);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  });
/** The browser reports a new address a little later. */
const arriveAt = (hash: string, heading: string) =>
  waitFor(() => {
    expect(window.location.hash).toBe(hash);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(heading);
  });
const button = (name: string) => screen.findByRole<HTMLButtonElement>('button', { name });
const press = async (name: string) => userEvent.click(await button(name));
const follow = async (name: string) => userEvent.click(await screen.findByRole('link', { name }));
const field = (name: string) => screen.findByRole<HTMLInputElement>('textbox', { name });
const write = async () => {
  await userEvent.type(await field('Template name'), 'News');
  await userEvent.type(await field('Subject'), 'Hello');
  await userEvent.type(await field('Text'), 'Hi');
};
const alerts = () => screen.queryAllByRole('alert').map(({ textContent }) => textContent);
const names = async (services: Fakes) =>
  (await services.templates.list()).map(({ name }) => name).sort();

describe('EC-047: from a campaign to a new template', () => {
  it('AC-1: returns to the same draft with the new template chosen', async () => {
    const services = await setUp();
    open(CAMPAIGN, services);
    await press('New template');
    await arriveAt(CHOICE, 'New template');
    await follow('Empty');
    await arriveAt(EMPTY, 'New template');
    await write();
    await press('Save');
    await arriveAt(CAMPAIGN, 'Edit campaign');
    expect((await field('Campaign name')).value).toBe('May sale');
    const choice = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Template' });
    expect(choice.selectedOptions[0]!.text).toBe('News');
    expect(screen.getByText('2 customers selected')).toBeTruthy();
    const [draft] = await services.campaigns.listDrafts();
    expect(draft).toMatchObject({ ...may, id: DRAFT, templateId: choice.value });
    expect(await names(services)).toEqual(['News', 'Old news']);
  });

  it('AC-2: offers an empty template and the four examples', async () => {
    open(CHOICE, await setUp());
    expect((await screen.findByRole('link', { name: 'Empty' })).getAttribute('href')).toBe(EMPTY);
    const examples = within(screen.getByRole('list', { name: 'Examples' })).getAllByRole('link');
    expect(examples.map((link) => link.getAttribute('href'))).toEqual(
      STARTER_TEMPLATES.map(({ id }) => `${CHOICE}/${id}`),
    );
    const back = screen.getByRole('link', { name: 'Back to the campaign' });
    expect(back.getAttribute('href')).toBe(CAMPAIGN);
    const current = screen.getByRole('link', { current: 'page' });
    expect(current.textContent).toBe('Campaigns');

    goTo(EMPTY);
    expect((await field('Text')).value).toBe('');
    goTo(`${CHOICE}/promotion`);
    expect((await field('Text')).value).toBe(STARTER_TEMPLATES[1]!.content.text);
  });

  it('AC-4: "Cancel" changes neither the draft nor the templates', async () => {
    const services = await setUp();
    const before = await services.campaigns.listDrafts();
    open(CAMPAIGN, services);
    await press('New template');
    await follow('Empty');
    await follow('Cancel');
    await arriveAt(CAMPAIGN, 'Edit campaign');
    expect(await services.campaigns.listDrafts()).toEqual(before);
    expect(await names(services)).toEqual(['Old news']);
  });

  it('AC-5, AC-7: saves a campaign that was just started, and puts its ID in the address', async () => {
    const services = fakeServices();
    open('#/campaigns/new', services);
    expect(await screen.findByText(/^There are no templates yet/)).toBeTruthy();
    expect(screen.queryByRole('combobox')).toBeNull();
    await userEvent.type(await field('Campaign name'), 'June sale');
    await userEvent.click(screen.getByRole('radio', { name: 'Everyone' }));
    const { length } = window.history;
    await press('New template');
    const id = '01'.repeat(16);
    await arriveAt(`#/campaigns/${id}/new-template`, 'New template');
    expect(await services.campaigns.listDrafts()).toMatchObject([
      { id, name: 'June sale', audience: { ...EMPTY_DRAFT.audience, everyone: true } },
    ]);
    // The empty form is no longer in the history.
    expect(window.history.length).toBe(length + 1);
    act(() => window.history.back());
    await arriveAt(`#/campaigns/${id}`, 'Edit campaign');
    expect((await field('Campaign name')).value).toBe('June sale');
  });

  it('stays on the campaign when saving fails, and makes one draft afterwards', async () => {
    const services = fakeServices();
    open('#/campaigns/new', services);
    await userEvent.type(await field('Campaign name'), 'June');
    services.campaigns.offline = true;
    await press('New template');
    expect(alerts()).toEqual([expect.stringContaining('internet connection')]);
    expect(window.location.hash).toBe('#/campaigns/new');
    expect((await field('Campaign name')).value).toBe('June');
    services.campaigns.offline = false;
    await press('New template');
    await arriveAt(`#/campaigns/${'01'.repeat(16)}/new-template`, 'New template');
    expect(await services.campaigns.listDrafts()).toHaveLength(1);
  });

  it('stays on the campaign when its name is too long', async () => {
    const services = await setUp();
    open(CAMPAIGN, services);
    await userEvent.click(await field('Campaign name'));
    await userEvent.paste('a'.repeat(100));
    await press('New template');
    expect(alerts()).toEqual(['The name is too long. It can have at most 100 characters.']);
    expect(window.location.hash).toBe(CAMPAIGN);
    expect(await services.campaigns.listDrafts()).toMatchObject([may]);
  });

  it('stays on the campaign when its draft was deleted, and then continues with a new one', async () => {
    const services = await setUp();
    open(CAMPAIGN, services);
    await button('New template');
    await services.campaigns.removeDraft(DRAFT);
    await press('New template');
    expect(alerts()).toEqual([expect.stringContaining('Nothing was saved')]);
    expect(window.location.hash).toBe(CAMPAIGN);
    expect(await services.campaigns.listDrafts()).toEqual([]);
    await press('New template');
    await waitFor(() => expect(window.location.hash).toMatch(/\/new-template$/));
    const [draft] = await services.campaigns.listDrafts();
    expect(draft).toMatchObject(may);
    expect(window.location.hash).toBe(`#/campaigns/${draft!.id}/new-template`);
  });

  it.each<[string, string, (services: Fakes) => Promise<unknown>]>([
    ['the draft was deleted', 'Nothing was saved', ({ campaigns }) => campaigns.removeDraft(DRAFT)],
    [
      'the connection is lost',
      'internet connection',
      ({ campaigns }) => Promise.resolve((campaigns.offline = true)),
    ],
    [
      'the name is too long',
      'The name is too long',
      async () => {
        await userEvent.click(await field('Campaign name'));
        await userEvent.paste('a'.repeat(100));
      },
    ],
  ])('shows why at the pressed button, once, when %s', async (_reason, text, prepare) => {
    const services = await setUp();
    open(CAMPAIGN, services);
    const newTemplate = await button('New template');
    await prepare(services);
    /** True when the message is above the recipients, so at "New template" and not at "Save". */
    const isAtTop = () => {
      const recipients = screen.getByRole('group', { name: 'Recipients' });
      const position = screen.getByRole('alert').compareDocumentPosition(recipients);
      return position === Node.DOCUMENT_POSITION_FOLLOWING;
    };
    await userEvent.click(newTemplate);
    expect(alerts()).toEqual([expect.stringContaining(text)]);
    expect(isAtTop()).toBe(true);
    expect(document.activeElement).toBe(newTemplate);
    await waitFor(() => expect(scroll).toHaveBeenCalledExactlyOnceWith({ block: 'nearest' }));
    expect(scroll.mock.contexts).toEqual([screen.getByRole('alert').parentElement]);

    if (text === 'Nothing was saved') return;
    await press('Save');
    expect(alerts()).toEqual([expect.stringContaining(text)]);
    expect(isAtTop()).toBe(false);
    expect(document.activeElement).toBe(await button('Save'));
    expect(scroll.mock.contexts.at(-1)).toBe(screen.getByRole('alert').parentElement);
  });

  it('does not pull her back from another screen after a slow save', async () => {
    const services = await setUp();
    const saving = Promise.withResolvers<boolean>();
    const save = vi.spyOn(services.campaigns, 'replaceDraft').mockReturnValue(saving.promise);
    open(CAMPAIGN, services);
    await press('New template');
    await press('Save');
    expect(save).toHaveBeenCalledOnce();
    goTo('#/settings');
    await act(async () => {
      saving.resolve(true);
      await saving.promise;
    });
    expect(window.location.hash).toBe('#/settings');
  });
});

describe('EC-047: saving the template', () => {
  it('AC-6: keeps the template and explains it when the draft was deleted meanwhile', async () => {
    const services = await setUp();
    open(EMPTY, services);
    await write();
    await services.campaigns.removeDraft(DRAFT);
    await press('Save');
    const message =
      'Your template was saved, but the campaign was deleted or confirmed on another device. So the template was not chosen in it. You can find the template in Templates.';
    expect(alerts()).toEqual([message]);
    expect(window.location.hash).toBe(EMPTY);
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    const links = ['Go to Templates', 'Back to Campaigns'].map((name) =>
      screen.getByRole('link', { name }).getAttribute('href'),
    );
    expect(links).toEqual(['#/templates', '#/campaigns']);
    expect(await names(services)).toEqual(['News', 'Old news']);
    expect(await services.campaigns.listDrafts()).toEqual([]);
    // Back does not open an old form.
    goTo(CHOICE);
    expect(alerts()).toEqual([message]);
  });

  it('makes one template when "Save" is pressed twice, and again after a lost reply', async () => {
    const services = await setUp();
    const { campaigns } = services;
    const realAdd = campaigns.addTemplate.bind(campaigns);
    const reply = Promise.withResolvers<boolean>();
    const add = vi.spyOn(campaigns, 'addTemplate').mockImplementationOnce(async (...content) => {
      await realAdd(...content);
      return reply.promise;
    });
    open(EMPTY, services);
    await write();
    await userEvent.dblClick(await button('Save'));
    expect(add).toHaveBeenCalledOnce();
    reply.reject(fakeError('unavailable'));
    expect((await screen.findByRole('alert')).textContent).toContain('internet connection');
    expect((await field('Text')).value).toBe('Hi');
    await press('Save');
    await arriveAt(CAMPAIGN, 'Edit campaign');
    expect(await names(services)).toEqual(['News', 'Old news']);
  });

  it('stays in the editor when the template has a problem', async () => {
    const services = await setUp();
    open(EMPTY, services);
    await write();
    await userEvent.click(await field('Text'));
    await userEvent.paste(' {{nickname}}');
    await press('Save');
    expect(alerts()).toEqual([expect.stringContaining('{{nickname}}')]);
    expect(window.location.hash).toBe(EMPTY);
    expect(await names(services)).toEqual(['Old news']);
    expect(await services.campaigns.listDrafts()).toMatchObject([may]);
  });
});

describe('EC-047: opening the address', () => {
  it.each([CHOICE, EMPTY])('says that the draft does not exist (%s)', async (hash) => {
    open(hash, fakeServices());
    expect(await screen.findByText('This campaign draft does not exist.')).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it.each([CHOICE, EMPTY])(
    'EC-024: shows a campaign that is no longer a draft (%s)',
    async (hash) => {
      const services = await setUp();
      await services.campaigns.startAttempt(DRAFT, 'a', () => true);
      open(hash, services);
      expect(await screen.findByText(/^Being prepared/)).toBeTruthy();
      expect(screen.queryByText('This campaign draft does not exist.')).toBeNull();
      expect(screen.queryByRole('textbox')).toBeNull();
      // The preparation stopped, so the page works again.
      services.clock.advanceMinutes(5);
      await press('Check again');
      await waitFor(() => expect(screen.queryByText(/^Being prepared/)).toBeNull());
      if (hash === EMPTY) expect(await field('Template name')).toBeTruthy();
      else expect(await screen.findByRole('link', { name: 'Back to the campaign' })).toBeTruthy();
    },
  );

  it.each([CHOICE, EMPTY])('EC-024: shows a campaign that is being sent (%s)', async (hash) => {
    const services = await setUp();
    await services.campaigns.startAttempt(DRAFT, 'a', () => true);
    await services.campaigns.finishAttempt(DRAFT, 'a', {
      template: { ...hello, updatedAt: services.clock.now() },
      details: { name: 'Example Shop', address: '', email: '', phone: '' },
      counts: newCounts(2),
      pictureCount: 0,
      confirmedBy: OWNER,
    });
    open(hash, services);
    expect(await screen.findByText('2 waiting of 2')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('May sale');
    expect(screen.queryByText('This campaign draft does not exist.')).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('link', { name: 'Back to the campaign' })).toBeNull();
  });

  it('can try again without a connection', async () => {
    const services = await setUp();
    services.campaigns.offline = true;
    open(EMPTY, services);
    await screen.findByRole('alert');
    services.campaigns.offline = false;
    await press('Try again');
    expect(await field('Template name')).toBeTruthy();
  });

  it.each([`${CHOICE}/`, `${CHOICE}/holiday`, '#/campaigns/may/new-template'])(
    'has no page at "%s"',
    (hash) => {
      open(hash, fakeServices());
      expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Page not found');
    },
  );
});
