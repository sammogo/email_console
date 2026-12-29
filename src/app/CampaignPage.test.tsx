// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeError } from '../adapters/fakes/fake-error.ts';
import { fakeServices } from '../adapters/fakes/fake-services.ts';
import { newCounts } from '../modules/campaigns/counts.ts';
import {
  createDraft,
  EMPTY_DRAFT,
  type Draft,
  type DraftContent,
} from '../modules/campaigns/drafts.ts';
import type { Audience } from '../modules/campaigns/recipients.ts';
import type { Customer } from '../modules/contacts/customers.ts';
import { createTemplate, EMPTY_TEMPLATE } from '../modules/templates/templates.ts';
import { EditCampaignPage, NewCampaignPage } from './CampaignPage.tsx';

beforeEach(() => {
  window.history.replaceState(null, '', '/#/campaigns/open');
  // jsdom has no screen to scroll.
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(cleanup);

type Fakes = ReturnType<typeof fakeServices>;

const OWNER = 'owner@example.com';
const NOBODY = EMPTY_DRAFT.audience;
/** The ID of the first new campaign. */
const NEW_ID = '01'.repeat(16);

const addCustomers = async (services: Fakes, count: number, start = 0) => {
  for (let number = start; number < start + count; number++) {
    await services.customers.add({
      id: `c${number}`,
      email: `c${number}@example.com`,
      firstName: '',
      lastName: '',
      linkCode: `code${number}`,
      createdAt: new Date(services.clock.now().getTime() + number),
    });
  }
};
/**
 * Two templates, the groups Loyal and Summer, and Ana, Bea, Cleo and Dora. Ana and Bea are loyal,
 * and Bea and Cleo are summer guests. Dora unsubscribed.
 */
const setUp = async () => {
  const services = fakeServices();
  const content = { ...EMPTY_TEMPLATE, subject: 'Hello', text: 'Hi' };
  await createTemplate(services, 'summer-news', { ...content, name: 'Summer news' });
  await createTemplate(services, 'spring-news', { ...content, name: 'Spring news' });
  await services.groups.add({ id: 'summer', name: 'Summer' });
  await services.groups.add({ id: 'loyal', name: 'Loyal' });
  const people: [string, string[]][] = [
    ['ana', ['loyal']],
    ['bea', ['loyal', 'summer']],
    ['cleo', ['summer']],
    ['dora', []],
  ];
  for (const [id, groupIds] of people) {
    const customer: Customer = {
      id,
      email: `${id}@example.com`,
      firstName: id,
      lastName: '',
      linkCode: `code of ${id}`,
      createdAt: services.clock.now(),
      groupIds,
    };
    await services.customers.add(customer);
  }
  services.suppressions.entries.set('dora', {
    unsubscribedAt: services.clock.now(),
    unsubscribedVia: 'owner',
  });
  return services;
};
const openNew = async (given?: Fakes) => {
  const services = given ?? (await setUp());
  render(<NewCampaignPage services={services} account={OWNER} />);
  await screen.findByRole('button', { name: 'Save' });
  return services;
};
const complete: DraftContent = {
  name: 'May sale',
  templateId: 'spring-news',
  audience: { ...NOBODY, everyone: true },
};
/** Opens a saved draft with the ID "one". */
const openDraft = async (
  change: Partial<DraftContent> = {},
  given?: Fakes,
  prepare?: (services: Fakes) => Promise<unknown>,
) => {
  const services = given ?? (await setUp());
  await createDraft(services, { id: 'one', createdBy: OWNER }, { ...complete, ...change });
  await prepare?.(services);
  render(<EditCampaignPage services={services} account={OWNER} id="one" />);
  await screen.findByRole('button', { name: 'Save' });
  return services;
};
const audience = (change: Partial<Audience>) => ({ audience: { ...NOBODY, ...change } });

const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const press = (name: string) => userEvent.click(button(name));
const nameField = () => screen.getByRole<HTMLInputElement>('textbox', { name: 'Campaign name' });
const template = () => screen.getByRole<HTMLSelectElement>('combobox', { name: 'Template' });
const choose = (name: string) => userEvent.click(screen.getByRole('radio', { name }));
const chosen = () =>
  screen
    .getAllByRole<HTMLInputElement>('radio')
    .filter(({ checked }) => checked)
    .map(({ labels }) => labels![0]!.textContent);
const list = (name: string) => within(screen.getByRole('list', { name }));
const tick = (listName: string, name: string) =>
  userEvent.click(list(listName).getByRole('checkbox', { name }));
const ticked = (listName: string) =>
  list(listName)
    .getAllByRole<HTMLInputElement>('checkbox')
    .filter(({ checked }) => checked)
    .map((box) => box.getAttribute('aria-label') ?? box.labels![0]!.textContent);
const SEND = 'Groups to send to';
const LEAVE_OUT = 'Groups to leave out';
const count = () => press('Count recipients');
const number = () =>
  within(screen.getByRole('region', { name: 'Number of recipients' })).getByRole('status');
const reasons = () =>
  within(number())
    .getAllByRole('listitem')
    .map(({ textContent }) => textContent);
const alerts = () => screen.queryAllByRole('alert').map(({ textContent }) => textContent);
const savedDrafts = (services: Fakes): Promise<Draft[]> => services.campaigns.listDrafts();

describe('EC-021 AC-1: saving', () => {
  it('saves a new campaign for everyone and returns to the list', async () => {
    const services = await openNew();
    expect([...template().options].map(({ text }) => text)).toEqual([
      'Choose a template',
      'Spring news',
      'Summer news',
    ]);
    await userEvent.type(nameField(), 'May sale');
    await userEvent.selectOptions(template(), 'Spring news');
    await choose('Everyone');
    await press('Save');
    expect(window.location.hash).toBe('#/campaigns');
    const created = { id: NEW_ID, createdBy: OWNER, createdAt: services.clock.now() };
    expect(await savedDrafts(services)).toEqual([{ ...complete, ...created }]);
  });

  it('shows the saved choices of a draft for everyone, and changes the same draft', async () => {
    const services = await openDraft(audience({ everyone: true, excludedGroupIds: ['summer'] }));
    expect([nameField().value, template().value]).toEqual(['May sale', 'spring-news']);
    expect(chosen()).toEqual(['Everyone']);
    expect(ticked(LEAVE_OUT)).toEqual(['Summer']);
    await userEvent.type(nameField(), ' 2');
    await tick(LEAVE_OUT, 'Loyal');
    await press('Save');
    expect(window.location.hash).toBe('#/campaigns');
    expect(await savedDrafts(services)).toMatchObject([
      {
        id: 'one',
        name: 'May sale 2',
        ...audience({ everyone: true, excludedGroupIds: ['loyal', 'summer'] }),
      },
    ]);
  });

  it('shows the saved groups of a draft', async () => {
    const services = await openDraft(audience({ groupIds: ['loyal', 'summer'] }));
    expect(chosen()).toEqual(['Groups']);
    expect(ticked(SEND)).toEqual(['Loyal', 'Summer']);
    expect(ticked(LEAVE_OUT)).toEqual([]);
    await tick(SEND, 'Loyal');
    await press('Save');
    expect((await savedDrafts(services))[0]!.audience).toEqual({ ...NOBODY, groupIds: ['summer'] });
  });

  it('shows the saved customers of a draft without reading them all', async () => {
    const services = fakeServices();
    await addCustomers(services, 60);
    const people = { customerIds: ['c1', 'c59'], linkCodes: ['code1', 'code59'] };
    await openDraft(audience(people), services);
    expect(chosen()).toEqual(['Selected customers']);
    expect(await screen.findByText('2 customers selected')).toBeTruthy();
    // The other one is not among the first 50.
    expect(ticked('Customers')).toEqual(['Select c59@example.com']);
    expect(services.customers.reads).toBe(50);
    await press('Show more');
    expect(ticked('Customers')).toEqual(['Select c59@example.com', 'Select c1@example.com']);
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select c1@example.com' }));
    await press('Save');
    expect((await savedDrafts(services))[0]!.audience).toEqual({
      ...NOBODY,
      customerIds: ['c59'],
      linkCodes: ['code59'],
    });
  });

  it('saves an incomplete draft', async () => {
    const services = await openNew();
    await press('Save');
    expect(window.location.hash).toBe('#/campaigns');
    expect(await savedDrafts(services)).toMatchObject([{ ...EMPTY_DRAFT, id: NEW_ID }]);
  });

  it('saves only the recipients of the option that is chosen in the end', async () => {
    const services = await openNew();
    await choose('Groups');
    await tick(SEND, 'Loyal');
    await choose('Everyone');
    expect(screen.queryByRole('list', { name: SEND })).toBeNull();
    await press('Save');
    expect((await savedDrafts(services))[0]!.audience).toEqual({ ...NOBODY, everyone: true });
  });

  it('makes one draft when the reply to the first save was lost', async () => {
    const services = await openNew();
    const { campaigns } = services;
    const realAdd = campaigns.addDraft.bind(campaigns);
    vi.spyOn(campaigns, 'addDraft').mockImplementationOnce(async (draft) => {
      await realAdd(draft);
      throw fakeError('unavailable');
    });
    await userEvent.type(nameField(), 'May');
    await press('Save');
    expect(alerts()).toEqual([expect.stringContaining('internet connection')]);
    expect(window.location.hash).toBe('#/campaigns/open');
    await userEvent.type(nameField(), ' sale');
    await press('Save');
    expect(await savedDrafts(services)).toMatchObject([{ id: NEW_ID, name: 'May sale' }]);
  });

  it('keeps the choices of a draft that was deleted meanwhile, and can save them as new', async () => {
    const services = await openDraft();
    await services.campaigns.removeDraft('one');
    await press('Save');
    expect(alerts()).toEqual([
      'Nothing was saved, because this draft was deleted or confirmed on another device. Your choices are still here. You can save them as a new campaign.',
    ]);
    expect(await savedDrafts(services)).toEqual([]);
    expect(button('Review').disabled).toBe(true);
    await press('Save as a new campaign');
    const saved = await savedDrafts(services);
    expect(saved).toMatchObject([complete]);
    expect(saved[0]!.id).toMatch(/^[0-9a-f]{32}$/);
    expect(window.location.hash).toBe('#/campaigns');
  });

  it('does not pull her back from another screen after a slow save, or accept changes', async () => {
    const services = await setUp();
    const saving = Promise.withResolvers<void>();
    vi.spyOn(services.campaigns, 'addDraft').mockReturnValue(saving.promise);
    const { unmount } = render(<NewCampaignPage services={services} account={OWNER} />);
    await screen.findByRole('button', { name: 'Save' });
    await press('Save');
    await userEvent.type(nameField(), 'x');
    await choose('Everyone');
    expect(nameField().value).toBe('');
    expect(chosen()).toEqual([]);
    unmount();
    await act(async () => {
      saving.resolve();
      await saving.promise;
    });
    expect(window.location.hash).toBe('#/campaigns/open');
  });
});

describe('EC-021: unsaved changes', () => {
  const asksBeforeClosing = () =>
    !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));

  it('asks before they are lost, but not when nothing is different', async () => {
    await openDraft(audience({ groupIds: ['summer', 'loyal'] }));
    expect(asksBeforeClosing()).toBe(false);
    await tick(SEND, 'Summer');
    expect(asksBeforeClosing()).toBe(true);
    await tick(SEND, 'Summer');
    expect(asksBeforeClosing()).toBe(false);
    await userEvent.type(nameField(), '!');
    expect(asksBeforeClosing()).toBe(true);
    await press('Save');
    expect(asksBeforeClosing()).toBe(false);
  });
});

describe('EC-021: the number of recipients', () => {
  it('AC-2: counts a customer in two chosen groups once', async () => {
    await openNew();
    await choose('Groups');
    await tick(SEND, 'Loyal');
    await tick(SEND, 'Summer');
    await count();
    expect(number().textContent).toBe('3 recipients, 0 skipped');
  });

  it('AC-3: leaves out an excluded group', async () => {
    await openNew();
    await choose('Everyone');
    await tick(LEAVE_OUT, 'Summer');
    await count();
    expect(within(number()).getByText('1 recipient')).toBeTruthy();
    expect(reasons()).toEqual(['Unsubscribed: 1', 'In a group that you left out: 2']);
  });

  it('AC-4: finds and ticks 3 people, of whom 1 is unsubscribed', async () => {
    const services = await openNew();
    await choose('Selected customers');
    await screen.findByText('4 customers');
    for (const name of ['ana', 'cleo', 'dora']) {
      const search = screen.getByRole('searchbox');
      await userEvent.clear(search);
      await userEvent.type(search, `${name}{Enter}`);
      await screen.findByText('1 customer found');
      await userEvent.click(
        screen.getByRole('checkbox', { name: `Select ${name} ${name}@example.com` }),
      );
    }
    expect(screen.getByText('3 customers selected')).toBeTruthy();
    await count();
    expect(number().textContent).toBe('2 recipients, 1 skippedUnsubscribed: 1');
    await press('Save');
    expect((await savedDrafts(services))[0]!.audience).toEqual({
      ...NOBODY,
      customerIds: ['ana', 'cleo', 'dora'],
      linkCodes: ['code of ana', 'code of cleo', 'code of dora'],
    });
  });

  it('is worked out only on request, and stays while she types the name', async () => {
    const services = await openNew();
    await count();
    expect(number().textContent).toBe('');
    await choose('Everyone');
    await userEvent.type(nameField(), 'May');
    expect(services.customers.reads).toBe(0);
    await count();
    expect(services.customers.reads).toBe(4);
    await userEvent.type(nameField(), ' sale');
    expect(number().textContent).toContain('3 recipients');
    expect(services.customers.reads).toBe(4);
    await tick(LEAVE_OUT, 'Loyal');
    expect(number().textContent).toBe('');
    expect(services.customers.reads).toBe(4);
  });

  it('never shows a late answer for an earlier choice', async () => {
    const services = await openNew();
    const everyone = await services.customers.listAll();
    const late = Promise.withResolvers<Customer[]>();
    vi.spyOn(services.customers, 'listAll').mockReturnValueOnce(late.promise);
    await choose('Everyone');
    await count();
    expect(number().textContent).toBe('Counting…');
    await choose('Groups');
    await tick(SEND, 'Loyal');
    await count();
    expect(number().textContent).toBe('2 recipients, 0 skipped');
    await act(async () => {
      late.resolve(everyone);
      await late.promise;
    });
    expect(number().textContent).toBe('2 recipients, 0 skipped');
  });

  it.each(['answer', 'failure'])(
    'ignores a late %s for an earlier choice, also when that is chosen again',
    async (end) => {
      const services = await openDraft(audience({ groupIds: ['loyal', 'summer'] }));
      const late = Promise.withResolvers<Customer[]>();
      const read = vi.spyOn(services.customers, 'listInGroups').mockReturnValueOnce(late.promise);
      // The count finds that this group is gone. Only a count that matters may say so.
      const lookUp = vi.spyOn(services.groups, 'get').mockResolvedValueOnce(undefined);
      await count();
      expect(number().textContent).toBe('Counting…');
      expect([read.mock.calls.length, lookUp.mock.calls.length]).toEqual([1, 2]);
      await tick(SEND, 'Loyal');
      expect(number().textContent).toBe('');
      expect(button('Count recipients').getAttribute('aria-disabled')).toBe('false');
      await tick(SEND, 'Loyal');
      expect(number().textContent).toBe('');
      await act(async () => {
        if (end === 'answer') late.resolve([]);
        else late.reject(fakeError('unavailable'));
        await new Promise((resolve) => setTimeout(resolve));
      });
      expect(number().textContent).toBe('');
      expect(alerts()).toEqual([]);
      await count();
      expect(number().textContent).toBe('3 recipients, 0 skipped');
    },
  );

  it('removes an old error when the choice changes', async () => {
    const services = await openNew();
    await choose('Everyone');
    services.suppressions.offline = true;
    await count();
    expect(alerts()).toHaveLength(1);
    await tick(LEAVE_OUT, 'Loyal');
    expect(alerts()).toEqual([]);
  });

  it('counts once when it is pressed twice', async () => {
    const services = await openNew();
    const late = Promise.withResolvers<Customer[]>();
    const read = vi.spyOn(services.customers, 'listAll').mockReturnValue(late.promise);
    await choose('Everyone');
    await count();
    expect(button('Count recipients').getAttribute('aria-disabled')).toBe('true');
    await count();
    expect(read).toHaveBeenCalledOnce();
  });

  it('explains a failure and can count again', async () => {
    const services = await openNew();
    await choose('Everyone');
    services.suppressions.offline = true;
    await count();
    expect(alerts()).toEqual([expect.stringContaining('internet connection')]);
    expect(number().textContent).toBe('');
    services.suppressions.offline = false;
    await count();
    expect(alerts()).toEqual([]);
    expect(number().textContent).toContain('3 recipients');
  });

  it('names every reason, also a damaged entry', async () => {
    const services = await setUp();
    services.suppressions.entries.set('ana', 'damaged');
    services.suppressions.entries.set('bea', { bouncedAt: services.clock.now() });
    const [ana] = await services.customers.getMany(['ana']);
    await services.customers.add({ ...ana!, id: 'eva', email: 'eva@example', linkCode: 'eva' });
    await openNew(services);
    await choose('Everyone');
    await count();
    expect(reasons()).toEqual([
      'Unsubscribed: 1',
      'Bounced: 1',
      'The email address is not valid: 1',
      'The do-not-send entry is damaged: 1',
    ]);
  });

  it.each([
    [['ana', 'gone'], '1 customer that you selected was deleted'],
    [['gone', 'lost'], '2 customers that you selected were deleted'],
  ])('says that selected customers are gone (%s)', async (customerIds, text) => {
    const linkCodes = customerIds.map((id) => `code of ${id}`);
    await openDraft(audience({ customerIds, linkCodes }));
    await count();
    expect(number().textContent).toContain(`${text} or got another email address`);
  });

  it('does not tick somebody else who has the address of a selected customer', async () => {
    const services = await openDraft(audience({ customerIds: ['ana'], linkCodes: ['old code'] }));
    const box = await screen.findByRole('checkbox', { name: 'Select ana ana@example.com' });
    expect(ticked('Customers')).toEqual([]);
    await userEvent.click(box);
    expect(ticked('Customers')).toEqual(['Select ana ana@example.com']);
    await press('Save');
    // The earlier customer stays, so that the count can warn that she is not reached.
    expect((await savedDrafts(services))[0]!.audience).toEqual({
      ...NOBODY,
      customerIds: ['ana', 'ana'],
      linkCodes: ['code of ana', 'old code'],
    });
  });

  const box = (id: string) =>
    screen.findByRole('checkbox', { name: `Select ${id} ${id}@example.com` });
  const savedKeys = async (services: Fakes) => {
    await press('Save');
    const { customerIds, linkCodes } = (await savedDrafts(services))[0]!.audience;
    return customerIds.map((id, index) => `${id}: ${linkCodes[index]}`);
  };

  it.each([
    ['ana', ['ana: code of ana', 'ana: code of cleo']],
    ['cleo', ['cleo: code of ana', 'cleo: code of cleo']],
  ])('after two customers swapped addresses, ticking %s keeps the other one', async (id, keys) => {
    // Each was selected at the address that the other one has now.
    const swapped = { customerIds: ['ana', 'cleo'], linkCodes: ['code of cleo', 'code of ana'] };
    const services = await openDraft(audience(swapped));
    await userEvent.click(await box(id));
    expect(ticked('Customers')).toEqual([`Select ${id} ${id}@example.com`]);
    expect(screen.getByText('2 customers selected')).toBeTruthy();
    expect(await savedKeys(services)).toEqual(keys);
  });

  it('after two customers swapped addresses, both can be ticked again', async () => {
    const swapped = { customerIds: ['ana', 'cleo'], linkCodes: ['code of cleo', 'code of ana'] };
    const services = await openDraft(audience(swapped));
    await userEvent.click(await box('ana'));
    await userEvent.click(await box('cleo'));
    await count();
    expect(number().textContent).toBe('2 recipients, 0 skipped');
    expect(await savedKeys(services)).toEqual(['ana: code of ana', 'cleo: code of cleo']);
  });

  it('unticks only one of two customers with the same ID', async () => {
    const both = { customerIds: ['ana', 'ana'], linkCodes: ['code of ana', 'code of zoe'] };
    const services = await openDraft(audience(both));
    await userEvent.click(await box('ana'));
    expect(ticked('Customers')).toEqual([]);
    expect(screen.getByText('1 customer selected')).toBeTruthy();
    expect(await savedKeys(services)).toEqual(['ana: code of zoe']);
  });

  it.each([
    ['one customer with two IDs', ['ana', 'zoe'], ['code of ana', 'code of ana']],
    ['two customers with one ID', ['ana', 'ana'], ['code of ana', 'code of zoe']],
    ['two customers with one ID, not sorted', ['ana', 'ana'], ['code of zoe', 'code of ana']],
  ])('opens a draft with %s without losing an entry', async (_name, customerIds, linkCodes) => {
    const isUnsaved = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
    const services = await openDraft(audience({ customerIds, linkCodes }));
    expect(await screen.findByText('2 customers selected')).toBeTruthy();
    expect(ticked('Customers')).toEqual(['Select ana ana@example.com']);
    // Another customer, ticked and unticked again, is not a change.
    await userEvent.click(await box('cleo'));
    expect(isUnsaved()).toBe(true);
    await userEvent.click(await box('cleo'));
    expect(isUnsaved()).toBe(false);
    const entries = customerIds.map((id, index) => `${id}: ${linkCodes[index]}`);
    expect(await savedKeys(services)).toEqual(entries.sort());
  });

  it('replaces the old ID of a customer who is ticked again after her address changed', async () => {
    const code = 'code of ana';
    const services = await openDraft(audience({ customerIds: ['zoe'], linkCodes: [code] }));
    await userEvent.click(
      await screen.findByRole('checkbox', { name: 'Select ana ana@example.com' }),
    );
    expect(screen.getByText('1 customer selected')).toBeTruthy();
    await count();
    expect(number().textContent).toBe('1 recipient, 0 skipped');
    await press('Save');
    expect((await savedDrafts(services))[0]!.audience).toEqual({
      ...NOBODY,
      customerIds: ['ana'],
      linkCodes: [code],
    });
  });

  it('does not silently drop a selected customer when somebody else with her old address is ticked', async () => {
    // Zoe was selected at the address that Ana has now, and has another address herself.
    await openDraft(audience({ customerIds: ['ana'], linkCodes: ['code of zoe'] }));
    const box = await screen.findByRole('checkbox', { name: 'Select ana ana@example.com' });
    await count();
    const warning = '1 customer that you selected was deleted or got another email address';
    expect(number().textContent).toContain(warning);
    await userEvent.click(box);
    await count();
    expect(number().textContent).toContain('1 recipient, 0 skipped');
    expect(number().textContent).toContain(warning);
  });

  it('counts a customer once in a draft with both of her IDs, and unticks both', async () => {
    const linkCodes = ['code of ana', 'code of ana'];
    await openDraft(audience({ customerIds: ['ana', 'zoe'], linkCodes }));
    await screen.findByText('2 customers selected');
    await count();
    expect(number().textContent).toBe('1 recipient, 0 skipped');
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select ana ana@example.com' }));
    expect(screen.getByText('No customers selected')).toBeTruthy();
  });
});

describe('EC-021: "Select all customers" while it is still reading', () => {
  const shown = () => screen.getByText(/customers? selected$/).textContent;
  /** Ana is ticked, and the answer with everyone is still on its way. */
  const setUpSlow = async () => {
    const services = await openNew();
    await choose('Selected customers');
    await userEvent.click(
      await screen.findByRole('checkbox', { name: 'Select ana ana@example.com' }),
    );
    const everyone = await services.customers.listAll();
    const reading = Promise.withResolvers<Customer[]>();
    vi.spyOn(services.customers, 'listAll').mockReturnValueOnce(reading.promise);
    await press('Select all customers');
    const finishReading = () =>
      act(async () => {
        reading.resolve(everyone);
        await reading.promise;
      });
    return { services, finishReading };
  };

  it('saves the customers that the screen shows as selected', async () => {
    const { services, finishReading } = await setUpSlow();
    const { campaigns } = services;
    const saving = Promise.withResolvers<void>();
    const realAdd = campaigns.addDraft.bind(campaigns);
    vi.spyOn(campaigns, 'addDraft').mockImplementation(async (draft) => {
      await saving.promise;
      await realAdd(draft);
    });
    await press('Save');
    await finishReading();
    const text = shown();
    // Does nothing when the first press is already saving.
    await press('Save');
    saving.resolve();
    await waitFor(() => expect(window.location.hash).toBe('#/campaigns'));
    const { length } = (await savedDrafts(services))[0]!.audience.customerIds;
    expect(`${length} ${length === 1 ? 'customer' : 'customers'} selected`).toBe(text);
  });

  it('selects nobody after "Clear selection"', async () => {
    const { finishReading } = await setUpSlow();
    const accepted = button('Clear selection').getAttribute('aria-disabled') !== 'true';
    await press('Clear selection');
    await finishReading();
    // A button that waits for the answer is also right.
    if (!accepted) await press('Clear selection');
    expect(shown()).toBe('No customers selected');
  });

  const WAITING = ['New template', 'Save', 'Count recipients', 'Review'];
  const waiting = () =>
    WAITING.filter((name) => button(name).getAttribute('aria-disabled') === 'true');
  const box = (id: string) =>
    screen.getByRole('checkbox', { name: `Select ${id} ${id}@example.com` });

  it('says so, and lets everything that uses the selection wait', async () => {
    const { services, finishReading } = await setUpSlow();
    await userEvent.type(nameField(), 'May sale');
    await userEvent.selectOptions(template(), 'Spring news');
    const text = screen.getByText(/^1 customer selected\. Selecting all customers…/);
    expect(text.getAttribute('aria-live')).toBe('polite');
    expect(waiting()).toEqual(WAITING);
    for (const name of WAITING) {
      await press(name);
      expect(document.activeElement).toBe(button(name));
    }
    expect(await savedDrafts(services)).toEqual([]);
    expect(number().textContent).toBe('');
    expect(window.location.hash).toBe('#/campaigns/open');

    await finishReading();
    expect(shown()).toBe('4 customers selected');
    expect(waiting()).toEqual([]);
    await count();
    expect(number().textContent).toContain('3 recipients, 1 skipped');
    await press('Review');
    await waitFor(() => expect(window.location.hash).toBe(`#/campaigns/${NEW_ID}/review`));
    expect((await savedDrafts(services))[0]!.audience.customerIds).toHaveLength(4);
  });

  it('keeps the focus on "Count recipients" when the answer arrives, and Enter then counts', async () => {
    const { finishReading } = await setUpSlow();
    const waitingButton = button('Count recipients');
    waitingButton.focus();
    await userEvent.keyboard('{Enter}');
    expect(number().textContent).toBe('');
    await finishReading();
    expect(shown()).toBe('4 customers selected');
    expect(document.activeElement).toBe(waitingButton);
    await userEvent.keyboard('{Enter}');
    expect(number().textContent).toContain('3 recipients, 1 skipped');
  });

  it.each([
    ['ticking', () => userEvent.click(box('bea')), '2 customers selected'],
    ['unticking', () => userEvent.click(box('ana')), 'No customers selected'],
    ['"Select all shown"', () => press('Select all shown'), '4 customers selected'],
  ])('is cancelled by %s, and the late answer changes nothing', async (_name, change, text) => {
    const { services, finishReading } = await setUpSlow();
    await services.customers.add({
      ...(await services.customers.getMany(['ana']))[0]!,
      id: 'late',
      linkCode: 'late',
    });
    await change();
    expect(shown()).toBe(text);
    expect(button('Save').getAttribute('aria-disabled')).toBe('false');
    await finishReading();
    expect(shown()).toBe(text);
  });

  it('does not hold up another option, and is not continued afterwards', async () => {
    const { services, finishReading } = await setUpSlow();
    await choose('Everyone');
    expect(button('Save').getAttribute('aria-disabled')).toBe('false');
    await count();
    expect(number().textContent).toContain('3 recipients, 1 skipped');
    await choose('Selected customers');
    await finishReading();
    expect(await screen.findByText('1 customer selected')).toBeTruthy();
    await choose('Groups');
    await press('Save');
    expect((await savedDrafts(services))[0]!.audience).toEqual(NOBODY);
  });

  it('can save after a failure, with the customers that are still selected', async () => {
    const services = await openNew();
    await choose('Selected customers');
    await screen.findByText('4 customers');
    await userEvent.click(box('ana'));
    services.customers.offline = true;
    await press('Select all customers');
    expect(alerts()).toEqual([expect.stringContaining('internet connection')]);
    expect(shown()).toBe('1 customer selected');
    await press('Save');
    expect((await savedDrafts(services))[0]!.audience.customerIds).toEqual(['ana']);
  });

  it('accepts no change of the customers while the draft is being saved', async () => {
    const services = await openNew();
    await choose('Selected customers');
    await screen.findByText('4 customers');
    await userEvent.click(box('ana'));
    const saving = Promise.withResolvers<void>();
    const add = vi.spyOn(services.campaigns, 'addDraft').mockReturnValue(saving.promise);
    await press('Save');
    await userEvent.click(box('bea'));
    for (const name of ['Select all shown', 'Select all customers', 'Clear selection']) {
      await press(name);
      expect(shown()).toBe('1 customer selected');
    }
    saving.resolve();
    await waitFor(() => expect(window.location.hash).toBe('#/campaigns'));
    expect(add.mock.lastCall![0].audience.customerIds).toEqual(['ana']);
  });
});

describe('EC-021: an out-of-date list', () => {
  it('warns when "Select all shown" selects a customer at her old address again', async () => {
    const services = await openNew();
    await choose('Selected customers');
    await screen.findByText('4 customers');
    const [ana] = await services.customers.getMany(['ana']);
    const moved = { id: 'new', email: 'new@example.com', firstName: 'ana', lastName: '' };
    expect(await services.customers.edit(ana!, moved)).toBe('saved');
    await userEvent.type(screen.getByRole('searchbox'), 'new{Enter}');
    await userEvent.click(
      await screen.findByRole('checkbox', { name: 'Select ana new@example.com' }),
    );
    await press('Clear search');
    expect(ticked('Customers')).toEqual([]);
    await press('Select all shown');
    expect(screen.getByText('4 customers selected')).toBeTruthy();
    await count();
    expect(number().textContent).toContain('2 recipients, 1 skipped');
    expect(number().textContent).toContain('1 customer that you selected was deleted or got');
  });
});

describe('EC-021 AC-5: "Review"', () => {
  it('is disabled until the name, template and recipients are filled in', async () => {
    await openNew();
    expect(chosen()).toEqual([]);
    expect(template().value).toBe('');
    const hint = 'To review the campaign, fill in its name, template and recipients.';
    expect(screen.getByText(hint)).toBeTruthy();
    expect(button('Review').disabled).toBe(true);
    await userEvent.type(nameField(), 'May sale');
    await userEvent.selectOptions(template(), 'Spring news');
    expect(button('Review').disabled).toBe(true);
    await choose('Groups');
    expect(button('Review').disabled).toBe(true);
    await tick(SEND, 'Loyal');
    expect(button('Review').disabled).toBe(false);
    expect(screen.queryByText(hint)).toBeNull();
    await userEvent.clear(nameField());
    expect(button('Review').disabled).toBe(true);
  });
});

describe('EC-023: opening the review', () => {
  it('saves a new campaign first, and Back returns to that draft', async () => {
    const services = await openNew();
    await userEvent.type(nameField(), 'May sale');
    await userEvent.selectOptions(template(), 'Spring news');
    await choose('Everyone');
    const addresses: string[] = [];
    const replace = vi.spyOn(window.history, 'replaceState');
    replace.mockImplementation((_data, _title, address) => addresses.push(String(address)));
    await press('Review');
    await waitFor(() => expect(window.location.hash).toBe(`#/campaigns/${NEW_ID}/review`));
    expect(await savedDrafts(services)).toMatchObject([{ ...complete, id: NEW_ID }]);
    expect(addresses).toEqual([`#/campaigns/${NEW_ID}`]);
  });

  it('saves the changes of a draft first, and then does not ask about them', async () => {
    const services = await openDraft();
    await userEvent.type(nameField(), ' 2');
    await press('Review');
    await waitFor(() => expect(window.location.hash).toBe('#/campaigns/one/review'));
    expect(await savedDrafts(services)).toMatchObject([{ id: 'one', name: 'May sale 2' }]);
    expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(true);
  });

  it('stays with the message when saving fails, and "Save" then leads to the list', async () => {
    const services = await openDraft();
    services.campaigns.offline = true;
    await press('Review');
    await waitFor(() => expect(alerts()).toEqual([expect.stringContaining('internet connection')]));
    expect(window.location.hash).toBe('#/campaigns/open');
    services.campaigns.offline = false;
    await press('Save');
    await waitFor(() => expect(window.location.hash).toBe('#/campaigns'));
  });

  it('stays when the draft was deleted on another device', async () => {
    const services = await openDraft();
    await services.campaigns.removeDraft('one');
    await press('Review');
    await waitFor(() => expect(alerts()).toEqual([expect.stringContaining('Nothing was saved')]));
    expect(window.location.hash).toBe('#/campaigns/open');
    expect(await savedDrafts(services)).toEqual([]);
  });

  it('waits while saving without losing the focus, and ignores "Save" meanwhile', async () => {
    const services = await openDraft();
    const saving = Promise.withResolvers<boolean>();
    const replace = vi.spyOn(services.campaigns, 'replaceDraft').mockReturnValue(saving.promise);
    await press('Review');
    const review = button('Review');
    expect([review.disabled, review.getAttribute('aria-disabled')]).toEqual([false, 'true']);
    expect(document.activeElement).toBe(review);
    await press('Save');
    await act(async () => {
      saving.resolve(true);
      await saving.promise;
    });
    await waitFor(() => expect(window.location.hash).toBe('#/campaigns/one/review'));
    expect(replace).toHaveBeenCalledOnce();
  });
});

describe('EC-021: deleted parts', () => {
  it('says that the template was deleted until she chooses another one', async () => {
    await openDraft({ templateId: 'gone' });
    expect(alerts()).toEqual(['The template of this campaign was deleted. Choose another one.']);
    expect(template().value).toBe('');
    expect(button('Review').disabled).toBe(true);
    await userEvent.selectOptions(template(), 'Summer news');
    expect(alerts()).toEqual([]);
    expect(button('Review').disabled).toBe(false);
  });

  it('says that a chosen group was deleted, and can remove it', async () => {
    const services = await openDraft(audience({ groupIds: ['loyal', 'gone'] }));
    expect(alerts()).toEqual([
      expect.stringContaining('A group that you chose for this campaign was deleted.'),
    ]);
    expect(alerts()[0]).not.toContain('left out');
    expect(button('Review').disabled).toBe(true);
    await press('Remove deleted groups');
    expect(alerts()).toEqual([]);
    expect(button('Review').disabled).toBe(false);
    await press('Save');
    expect((await savedDrafts(services))[0]!.audience).toEqual({ ...NOBODY, groupIds: ['loyal'] });
  });

  it('warns about a deleted group that was left out, also when no group is left', async () => {
    const choice = audience({ everyone: true, excludedGroupIds: ['loyal', 'summer'] });
    await openDraft(choice, undefined, async ({ groups }) => {
      await groups.remove('loyal');
      await groups.remove('summer');
    });
    expect(alerts()).toEqual([
      expect.stringContaining(
        'A group that you left out was deleted. Its former members could now receive this campaign.',
      ),
    ]);
    expect(alerts()[0]).not.toContain('that you chose');
    expect(button('Review').disabled).toBe(true);
    await press('Remove deleted groups');
    expect(alerts()).toEqual([]);
  });

  it('notices while counting that a group was just deleted', async () => {
    const services = await openDraft(audience({ groupIds: ['loyal', 'summer'] }));
    await services.groups.remove('summer');
    expect(alerts()).toEqual([]);
    await count();
    expect(number().textContent).toBe('2 recipients, 0 skipped');
    await waitFor(() => expect(alerts()).toHaveLength(1));
    expect(button('Review').disabled).toBe(true);
  });

  it('says that a draft does not exist', async () => {
    render(<EditCampaignPage services={fakeServices()} account={OWNER} id="one" />);
    expect(await screen.findByText('This campaign draft does not exist.')).toBeTruthy();
    const link = screen.getByRole('link', { name: 'Back to Campaigns' });
    expect(link.getAttribute('href')).toBe('#/campaigns');
  });

  it('EC-024 AC-3: shows a campaign that is being prepared, and edits it when it is a draft again', async () => {
    const services = await setUp();
    await createDraft(services, { id: 'one', createdBy: OWNER }, complete);
    await services.campaigns.startAttempt('one', 'a', () => true);
    render(<EditCampaignPage services={services} account={OWNER} id="one" />);
    // Another device can finish while the page is open, so it says only what it saw.
    expect((await screen.findByText(/^Being prepared/)).textContent).toBe(
      'Being prepared when this page last checked. The email and its recipients were being saved, perhaps on another device, and nothing had been sent yet. Press “Check again” to see the status now.',
    );
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Campaign');
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('May sale');
    expect(screen.queryByRole('textbox')).toBeNull();
    // It did not read what can be chosen.
    expect(services.templates.reads).toBe(0);
    services.clock.advanceMinutes(5);
    await press('Check again');
    expect(await screen.findByRole('button', { name: 'Save' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Edit campaign');
    expect(nameField().value).toBe('May sale');
  });
});

describe('EC-024: when the status changes while a stopped campaign is opened', () => {
  type Change = (services: Fakes) => Promise<unknown>;
  const start: Change = ({ campaigns }) => campaigns.startAttempt('one', 'b', () => true);
  const startAndStop: Change = async (services) => {
    await start(services);
    services.clock.advanceMinutes(5);
  };
  /** This device makes it a draft again, and sleeps each time while `change` happens. */
  const openWhile = async (change: Change, times = 1) => {
    const services = await setUp();
    const { campaigns, clock } = services;
    await createDraft(services, { id: 'one', createdBy: OWNER }, complete);
    await campaigns.startAttempt('one', 'a', () => true);
    clock.advanceMinutes(5);
    const release = campaigns.releaseStopped.bind(campaigns);
    const spy = vi.spyOn(campaigns, 'releaseStopped');
    for (let time = 0; time < times; time++) {
      spy.mockImplementationOnce(async (id) => {
        const result = await release(id);
        await change(services);
        return result;
      });
    }
    render(<EditCampaignPage services={services} account={OWNER} id="one" />);
  };
  const missing = () => screen.queryByText('This campaign draft does not exist.');

  it('shows that another device is preparing it', async () => {
    await openWhile(start);
    expect(await screen.findByText(/^Being prepared/)).toBeTruthy();
    expect(missing()).toBeNull();
  });

  it('shows that another device confirmed it', async () => {
    await openWhile(async (services) => {
      await start(services);
      await services.campaigns.finishAttempt('one', 'b', {
        template: { ...EMPTY_TEMPLATE, subject: 'Hello', updatedAt: services.clock.now() },
        details: { name: 'Example Shop', address: '', email: '', phone: '' },
        counts: newCounts(3),
        pictureCount: 0,
        confirmedBy: OWNER,
      });
    });
    expect(await screen.findByText('3 waiting of 3')).toBeTruthy();
    expect(missing()).toBeNull();
  });

  it('opens the editor when it is a draft once more', async () => {
    await openWhile(startAndStop);
    expect(await screen.findByRole('button', { name: 'Save' })).toBeTruthy();
    expect(nameField().value).toBe('May sale');
  });

  it('says that it does not exist when it was deleted', async () => {
    await openWhile(({ campaigns }) => campaigns.removeDraft('one'));
    await waitFor(() => expect(missing()).toBeTruthy());
  });

  it('claims nothing when the status keeps changing, and can try again', async () => {
    await openWhile(startAndStop, 3);
    expect((await screen.findByRole('alert')).textContent).toContain('Something went wrong');
    expect(missing()).toBeNull();
    await press('Try again');
    expect(await screen.findByRole('button', { name: 'Save' })).toBeTruthy();
  });
});

describe('EC-021: when something is missing', () => {
  it('links to the templates, customers and groups when there are none yet', async () => {
    await openNew(fakeServices());
    await choose('Groups');
    const links = screen.getAllByRole('link').map((link) => link.getAttribute('href'));
    expect(links).toEqual(['#/templates', '#/customers', '#/groups', '#/campaigns']);
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByRole('list')).toBeNull();
    await choose('Selected customers');
    expect(screen.queryByRole('searchbox')).toBeNull();
  });

  it.each([
    ['a new campaign', NewCampaignPage],
    ['a draft', EditCampaignPage],
  ])('can try again when %s cannot be opened', async (_name, Page) => {
    const services = await setUp();
    await createDraft(services, { id: 'one', createdBy: OWNER }, complete);
    services.templates.offline = true;
    render(<Page services={services} account={OWNER} id="one" />);
    expect((await screen.findByRole('alert')).textContent).toContain('internet connection');
    services.templates.offline = false;
    await press('Try again');
    expect(await screen.findByRole('button', { name: 'Save' })).toBeTruthy();
  });

  it('can try again when the customers cannot be read', async () => {
    const services = await openNew();
    services.customers.offline = true;
    await choose('Selected customers');
    expect(alerts()).toEqual([expect.stringContaining('internet connection')]);
    services.customers.offline = false;
    await press('Try again');
    expect(await screen.findByText('4 customers')).toBeTruthy();
  });
});

describe('EC-021: the limits', () => {
  it('saves 1,500 selected customers, but not 1,501', async () => {
    const services = fakeServices();
    await addCustomers(services, 1500);
    await openNew(services);
    await choose('Selected customers');
    await screen.findByText('1,500 customers');
    await addCustomers(services, 1, 1500);
    await press('Select all customers');
    expect(await screen.findByText('1,501 customers selected')).toBeTruthy();
    expect(alerts()).toEqual([
      'You can select at most 1,500 customers. Choose “Everyone” or a group to reach more.',
    ]);
    await press('Save');
    expect(await savedDrafts(services)).toEqual([]);
    expect(window.location.hash).toBe('#/campaigns/open');
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select c1499@example.com' }));
    expect(alerts()).toEqual([]);
    await press('Save');
    const [draft] = await savedDrafts(services);
    expect(draft!.audience.customerIds).toHaveLength(1500);
    expect(draft!.audience.linkCodes).toHaveLength(1500);
  });

  it('blocks "Review" for too many customers without taking its focus away', async () => {
    const services = fakeServices();
    await addCustomers(services, 1501);
    const people = { customerIds: ['c1'], linkCodes: ['code1'] };
    await openDraft({ templateId: 'spring-news', ...audience(people) }, services, (given) =>
      createTemplate(given, 'spring-news', {
        ...EMPTY_TEMPLATE,
        name: 'Spring news',
        subject: 'Hello',
        text: 'Hi',
      }),
    );
    await screen.findByText('1,501 customers');
    const everyone = await services.customers.listAll();
    const reading = Promise.withResolvers<Customer[]>();
    vi.spyOn(services.customers, 'listAll').mockReturnValueOnce(reading.promise);
    await press('Select all customers');
    await press('Review');
    reading.resolve(everyone);
    await screen.findByText('1,501 customers selected');
    const review = button('Review');
    expect(document.activeElement).toBe(review);
    expect([review.disabled, review.getAttribute('aria-disabled')]).toEqual([false, 'true']);
    await press('Review');
    expect(window.location.hash).toBe('#/campaigns/open');
    await press('Clear selection');
    expect(review.disabled).toBe(true);
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select c1500@example.com' }));
    // The blocked press is not remembered.
    expect(window.location.hash).toBe('#/campaigns/open');
  });

  it('explains a name that is too long', async () => {
    const services = await openNew();
    await userEvent.click(nameField());
    await userEvent.paste('a'.repeat(101));
    expect(alerts()).toEqual(['The name is too long. It can have at most 100 characters.']);
    await press('Save');
    expect(await savedDrafts(services)).toEqual([]);
  });
});
