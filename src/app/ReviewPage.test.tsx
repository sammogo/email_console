// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeError } from '../adapters/fakes/fake-error.ts';
import { fakeServices } from '../adapters/fakes/fake-services.ts';
import type { BusinessDetails } from '../modules/campaigns/business-details.ts';
import { confirmCampaign, openReview } from '../modules/campaigns/confirm.ts';
import { EMPTY_DRAFT, type DraftContent } from '../modules/campaigns/drafts.ts';
import type { Audience } from '../modules/campaigns/recipients.ts';
import type { Customer } from '../modules/contacts/customers.ts';
import type { TemplatePicture } from '../modules/templates/pictures.ts';
import { EMPTY_TEMPLATE, type TemplateContent } from '../modules/templates/templates.ts';
import { Panel } from './Panel.tsx';

const ID = 'c'.repeat(32);
const TEMPLATE = 'a'.repeat(32);
const CAMPAIGN = `#/campaigns/${ID}`;
const REVIEW = `${CAMPAIGN}/review`;

beforeEach(() => window.history.replaceState(null, '', `/${REVIEW}`));
afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

type Fakes = ReturnType<typeof fakeServices>;

const DETAILS: BusinessDetails = {
  name: 'Example Shop',
  address: '1 Main Street',
  email: 'shop@example.com',
  phone: '',
};
const rose: TemplatePicture = {
  data: new Uint8Array([1, 2, 3]),
  type: 'image/jpeg',
  width: 1000,
  height: 750,
  alt: 'A rose',
  position: 'above',
};
const audience = (change: Partial<Audience>) => ({
  audience: { ...EMPTY_DRAFT.audience, ...change },
});
const saveTemplate = (
  services: Fakes,
  change: Partial<TemplateContent> = {},
  pictures: TemplatePicture[] = [rose],
) =>
  services.templates.add(
    {
      ...EMPTY_TEMPLATE,
      name: 'Spring news',
      subject: 'Hello {{firstName}}',
      text: 'Hi {{firstName}}, welcome',
      ...change,
      id: TEMPLATE,
      updatedAt: services.clock.now(),
    },
    pictures,
  );
const saveDraft = (services: Fakes, change: Partial<DraftContent> = {}) =>
  services.campaigns.addDraft({
    name: 'May sale',
    templateId: TEMPLATE,
    ...audience({ everyone: true }),
    ...change,
    id: ID,
    createdBy: 'owner@example.com',
    createdAt: services.clock.now(),
  });
const add = (services: Fakes, id: string, change: Partial<Customer> = {}) =>
  services.customers.add({
    id,
    email: `${id}@example.com`,
    firstName: id,
    lastName: '',
    linkCode: `code${id}`,
    createdAt: services.clock.now(),
    ...change,
  });
/** A draft for everyone that can be sent to Ana. */
const setUp = async () => {
  const services = fakeServices();
  await services.business.save(DETAILS);
  services.senders.entries = [
    { id: 's', email: 'sender@example.com', lastRunAt: services.clock.now(), emailsLeft: 9 },
  ];
  services.senders.chosen = 's';
  await saveTemplate(services);
  await add(services, 'ana');
  await saveDraft(services);
  return services;
};
const show = (services: Fakes) => render(<Panel address="owner@example.com" services={services} />);
/** Waits until the review is there. */
const open = async (services: Fakes) => {
  const result = show(services);
  await screen.findByRole('button', { name: 'Confirm and send' });
  return result;
};

const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name });
const press = (name: string | RegExp) => userEvent.click(button(name));
const region = (name: string) => screen.queryByRole('region', { name });
const texts = (elements: HTMLElement[]) => elements.map(({ textContent }) => textContent);
const facts = () =>
  [...document.querySelectorAll('dl[aria-label="Summary"] dd')].map((fact) => fact.textContent);
const causes = () => {
  const area = region('What stops this campaign');
  if (!area) return [];
  return [...area.querySelectorAll(':scope > ul > li')].map((cause) => [
    cause.textContent,
    ...[...cause.querySelectorAll('a')].map((link) => link.getAttribute('href')),
  ]);
};
const confirm = () => {
  const { disabled } = button('Confirm and send');
  return [disabled, button('Confirm and send').getAttribute('aria-disabled')];
};
const READY = [false, 'false'];
const BLOCKED = [true, 'true'];
const OLD = /^This review is more than 15 minutes old/;
const SETTINGS_ACCOUNT = 'Sending account in Settings';

describe('EC-023 AC-1: the review', () => {
  it('shows the numbers, the sending address, the date and the email with its picture', async () => {
    const services = await setUp();
    await open(services);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Review campaign');
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('May sale');
    expect(facts()).toEqual([
      '1 recipient',
      'Example Shop <sender@example.com>',
      'Monday, January 5, 2026This is an estimate for sending from today, with at most 100 emails per day.',
    ]);
    const email = within(region('Email to send')!);
    expect(email.getByText('Template: Spring news')).toBeTruthy();
    expect(email.getByText('Shown for ana ana@example.com')).toBeTruthy();
    expect(texts(email.getAllByRole('definition'))).toEqual([
      'Example Shop <sender@example.com>',
      'Hello ana',
    ]);
    const html = email.getByTitle('Email preview').getAttribute('srcdoc');
    expect(html).toContain('Hi ana, welcome');
    expect(html).toContain('<img src="data:image/jpeg;base64,AQID" alt="A rose"');
    expect([region('What stops this campaign'), region('Warnings')]).toEqual([null, null]);
    expect(confirm()).toEqual(READY);
    // Showing the email reads nothing a second time.
    expect(services.customers.reads).toBe(1);
    expect([services.business.reads, services.templates.reads]).toEqual([1, 1]);
  });

  it('includes the emails of other campaigns in the date', async () => {
    const services = await setUp();
    await add(services, 'bea');
    services.dailyLimit.saved = 1;
    const running = { total: 1, sent: 0, failed: 0, uncertain: 0, skipped: 0 };
    services.campaigns.running = [running];
    await open(services);
    expect(facts()[0]).toBe('2 recipients');
    expect(facts()[2]).toBe(
      'Wednesday, January 7, 2026This is an estimate for sending from today, with at most 1 email per day. It includes 1 email of other campaigns that is still waiting.',
    );
    services.campaigns.running = [running, running];
    await press('Refresh review');
    await waitFor(() => expect(facts()[2]).toContain('Thursday, January 8, 2026'));
    expect(facts()[2]).toContain('It includes 2 emails of other campaigns that are still waiting.');
  });

  it('can show the email as on a computer', async () => {
    await open(await setUp());
    const area = screen.getByTitle('Email preview').parentElement!;
    expect(area.style.width).toBe('375px');
    await userEvent.click(screen.getByRole('radio', { name: 'Computer' }));
    expect(area.style.width).toBe('600px');
  });

  it('says that nothing was sent, and what confirming means', async () => {
    const services = await setUp();
    await open(services);
    expect(screen.getByRole('status').textContent).toBe(
      'Nothing has been sent. Please check everything on this page.',
    );
    const note = document.getElementById(
      button('Confirm and send').getAttribute('aria-describedby')!,
    )!;
    expect(note.textContent).toBe(
      'After you confirm, the email and its recipients stay as they are now. You cannot change them any more.',
    );
  });

  it('leads back to the campaign, and says when the draft does not exist', async () => {
    const services = await setUp();
    const { unmount } = await open(services);
    const link = screen.getByRole('link', { name: 'Back to the campaign' });
    expect(link.getAttribute('href')).toBe(CAMPAIGN);
    unmount();
    await services.campaigns.removeDraft(ID);
    show(services);
    expect(await screen.findByText('This campaign does not exist.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Back to Campaigns' }).getAttribute('href')).toBe(
      '#/campaigns',
    );
    expect(screen.queryByRole('button', { name: 'Confirm and send' })).toBeNull();
  });
});

describe('EC-023 AC-2: skipped customers', () => {
  it('shows the number for each reason, which opens and closes the names', async () => {
    const services = await setUp();
    const at = services.clock.now();
    for (const id of ['bea', 'cleo', 'dora', 'eva']) await add(services, id);
    const unsubscribed = { unsubscribedAt: at, unsubscribedVia: 'owner' };
    services.suppressions.entries.set('bea', unsubscribed);
    services.suppressions.entries.set('cleo', unsubscribed);
    services.suppressions.entries.set('dora', { bouncedAt: at });
    services.suppressions.entries.set('eva', 'damaged');
    await open(services);
    const skipped = within(region('Skipped customers')!);
    expect(skipped.getByRole('heading').textContent).toBe('4 skipped');
    expect(texts(skipped.getAllByRole('button'))).toEqual([
      'Unsubscribed: 2',
      'Bounced: 1',
      'The do-not-send entry is damaged: 1',
    ]);
    expect(skipped.queryByRole('list')).toBeNull();
    await press('Unsubscribed: 2');
    expect(button('Unsubscribed: 2').getAttribute('aria-expanded')).toBe('true');
    const names = within(skipped.getByRole('list', { name: 'Unsubscribed' }));
    expect(texts(names.getAllByRole('listitem'))).toEqual([
      'bea bea@example.com',
      'cleo cleo@example.com',
    ]);
    await press('Unsubscribed: 2');
    expect(button('Unsubscribed: 2').getAttribute('aria-expanded')).toBe('false');
    expect(skipped.queryByRole('list')).toBeNull();
  });

  it('shows 50 names at a time, and continues at the first new one', async () => {
    const services = await setUp();
    for (let number = 100; number < 201; number++) {
      await add(services, `c${number}`);
      services.suppressions.entries.set(`c${number}`, 'damaged');
    }
    await open(services);
    await press('The do-not-send entry is damaged: 101');
    const names = () => within(region('Skipped customers')!).getAllByRole('listitem');
    expect(names()).toHaveLength(50);
    await press('Show more');
    expect(names()).toHaveLength(100);
    expect(document.activeElement).toBe(names()[50]);
    await press('Show more');
    expect(names()).toHaveLength(101);
    expect(document.activeElement).toBe(names()[100]);
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
  });
});

describe('EC-023 AC-4: a blocked review', () => {
  it('disables confirming, and each cause links to the screen that fixes it', async () => {
    const services = await setUp();
    await services.business.save({ ...DETAILS, name: '', address: '' });
    services.senders.chosen = undefined;
    services.siteAddress = 'http://192.0.2.1';
    const groups = { groupIds: ['x', 'y'], excludedGroupIds: ['z'] };
    await saveDraft(services, { name: '', templateId: 'gone', ...audience(groups) });
    await open(services);
    expect(confirm()).toEqual(BLOCKED);
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Untitled campaign');
    expect(causes()).toEqual([
      ['The campaign has no name. Enter a name', CAMPAIGN],
      ['The template of this campaign was deleted. Choose another template', CAMPAIGN],
      [
        '1 group that you left out was deleted. The former members could now receive this campaign. Check the groups to leave out',
        CAMPAIGN,
      ],
      ['2 groups that you chose were deleted. Check the chosen groups', CAMPAIGN],
      ['Nobody would receive this campaign. Choose the recipients', CAMPAIGN],
      [
        `No sending account is chosen, so nothing can be sent. Choose the account that sends your emails under "Sending account" in Settings. ${SETTINGS_ACCOUNT}`,
        '#/settings',
      ],
      [
        'These business details are missing:Business nameMailing addressBusiness details in Settings',
        '#/settings',
      ],
      [
        'The unsubscribe link cannot work at the web address where the Email Console is open now. Open the Email Console at its usual web address, or ask the person who set it up.',
      ],
    ]);
    expect(facts()).toEqual([
      '0 recipients',
      'No sending account chosen',
      'None, because there are no recipients',
    ]);
    expect(region('Email to send')!.textContent).toBe(
      'EmailThere is no email to show, because the campaign has no template.',
    );
  });

  it('links to the campaign when no template is chosen', async () => {
    const services = await setUp();
    await saveDraft(services, { templateId: '' });
    await open(services);
    expect(causes()).toEqual([['No template is chosen. Choose a template', CAMPAIGN]]);
  });

  it('says that everyone is skipped, with the reasons, and still shows the email', async () => {
    const services = await setUp();
    services.suppressions.entries.set('ana', { bouncedAt: services.clock.now() });
    await open(services);
    expect(causes()).toEqual([
      [
        'Every customer that you chose is skipped, so nobody would receive this campaign. The reasons are below. Choose the recipients',
        CAMPAIGN,
      ],
    ]);
    expect(button('Bounced: 1')).toBeTruthy();
    expect(
      screen.getByText('There are no recipients, so this is the made-up customer Ana Example.'),
    ).toBeTruthy();
    expect(screen.getByTitle('Email preview').getAttribute('srcdoc')).toContain('Hi Ana, welcome');
  });

  it('links to the template, and to a customer whose email has a problem', async () => {
    const services = await setUp();
    await saveTemplate(
      services,
      {
        subject: '{{firstName}}',
        heading: '{{nick}}',
        fallbacks: { ...EMPTY_TEMPLATE.fallbacks, firstName: '' },
      },
      [{ ...rose, alt: '' }],
    );
    await add(services, 'bea', { firstName: '' });
    await add(services, 'cleo', { linkCode: '-' });
    await open(services);
    const template = `#/templates/${TEMPLATE}`;
    expect(causes()).toEqual([
      [
        'The heading has the unknown field "{{nick}}". Only {{firstName}}, {{lastName}} and {{fullName}} can be filled in. Edit the template',
        template,
      ],
      ['Picture 1 has no description. Edit the template', template],
      [
        'The subject is empty. The first customer with this problem: bea@example.com Edit the template',
        '#/customers/bea',
        template,
      ],
      [
        'The unsubscribe link of this customer is damaged. The first customer with this problem: cleo cleo@example.com ',
        '#/customers/cleo',
      ],
    ]);
  });
});

describe('EC-023: warnings that do not block', () => {
  const warnings = () => region('Warnings')!;

  it('AC-6: names the parts that are still in square brackets', async () => {
    const services = await setUp();
    await saveTemplate(services, { heading: 'Say hello to [product name]' });
    await open(services);
    const parts = within(warnings()).getByRole('list', { name: 'Parts to replace' });
    expect(parts.textContent).toBe('[product name]');
    const link = within(warnings()).getByRole('link', { name: 'Replace them in the template' });
    expect(link.getAttribute('href')).toBe(`#/templates/${TEMPLATE}`);
    expect(warnings().textContent).toContain('It does not stop you from sending:');
    expect(confirm()).toEqual(READY);
  });

  it('does not say that she can send while something else blocks it', async () => {
    const services = await setUp();
    await saveTemplate(services, { heading: '[product name]' });
    services.senders.chosen = undefined;
    await open(services);
    expect(warnings().textContent).toMatch(/^Please check this too:/);
    expect(warnings().textContent).not.toContain('stop you');
    expect(confirm()).toEqual(BLOCKED);
  });

  it('says that the sending account is not responding', async () => {
    const services = await setUp();
    services.clock.advanceMinutes(61);
    await open(services);
    expect(warnings().textContent).toContain('The chosen sending account is not responding');
    const link = within(warnings()).getByRole('link', { name: SETTINGS_ACCOUNT });
    expect(link.getAttribute('href')).toBe('#/settings');
    expect(within(warnings()).queryByRole('list')).toBeNull();
    expect(facts()[1]).toBe('Example Shop <sender@example.com>');
    expect(confirm()).toEqual(READY);
  });

  it('says that a selected customer is gone', async () => {
    const services = await setUp();
    const people = { customerIds: ['ana', 'gone'], linkCodes: ['codeana', 'codegone'] };
    await saveDraft(services, audience(people));
    await open(services);
    expect(warnings().textContent).toContain(
      '1 customer that you selected was deleted or got another email address',
    );
    expect(confirm()).toEqual(READY);
  });
});

describe('EC-023 AC-5: an old review', () => {
  /** Only the timer of the page, so that the rest of the test runs as usual. */
  const openWithTimer = async (services: Fakes) => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    await open(services);
  };
  const nextLook = () =>
    act(() => {
      vi.advanceTimersByTime(5_000);
    });

  it('is noticed while the page is open, and can be refreshed', async () => {
    const services = await setUp();
    await openWithTimer(services);
    services.clock.advanceMinutes(15);
    nextLook();
    expect(screen.queryByText(OLD)).toBeNull();
    expect(confirm()).toEqual(READY);

    button('Confirm and send').focus();
    services.clock.advanceMinutes(1);
    nextLook();
    expect(screen.getByRole('alert').textContent).toMatch(OLD);
    // It keeps the keyboard focus.
    expect(confirm()).toEqual([false, 'true']);
    expect(document.activeElement).toBe(button('Confirm and send'));
    // Nothing looks at the clock any more.
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();

    await press('Refresh review');
    await waitFor(() => expect(confirm()).toEqual(READY));
    expect(screen.queryByText(OLD)).toBeNull();
    expect(document.activeElement).toBe(button('Refresh review'));
  });

  it('is noticed as soon as she returns to the page', async () => {
    const services = await setUp();
    const { unmount } = await open(services);
    services.clock.advanceMinutes(16);
    const look = () =>
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
    look();
    expect(screen.getByRole('alert').textContent).toMatch(OLD);
    unmount();
    const now = vi.spyOn(services.clock, 'now');
    look();
    expect(now).not.toHaveBeenCalled();
  });

  it('is noticed when she returns at the very moment the review appears', async () => {
    const services = await setUp();
    // It is told about the review right after it is on the page, before anything else can run.
    const observer = new MutationObserver(() => {
      if (facts().length === 0) return;
      observer.disconnect();
      services.clock.advanceMinutes(16);
      document.dispatchEvent(new Event('visibilitychange'));
    });
    observer.observe(document.body, { childList: true, subtree: true });
    await open(services);
    expect((await screen.findByRole('alert')).textContent).toMatch(OLD);
  });

  it('is noticed when it became old just before the page starts to look', async () => {
    const services = await setUp();
    const listen = document.addEventListener.bind(document);
    vi.spyOn(document, 'addEventListener').mockImplementation(
      (name: string, listener: EventListenerOrEventListenerObject) => {
        if (name === 'visibilitychange') services.clock.advanceMinutes(16);
        listen(name, listener);
      },
    );
    await open(services);
    expect((await screen.findByRole('alert')).textContent).toMatch(OLD);
  });
});

describe('EC-024: confirming', () => {
  const alert = async () => (await screen.findByRole('alert')).textContent;
  const showLink = () => screen.getByRole('link', { name: 'Show the campaign' });
  /** Loses the connection after this many steps that save something. */
  const stopAfter = (services: Fakes, saves: number) => {
    const { campaigns } = services;
    const start = campaigns.startAttempt.bind(campaigns);
    vi.spyOn(campaigns, 'startAttempt').mockImplementationOnce((...values) => {
      campaigns.stepsLeft = saves;
      return start(...values);
    });
  };

  it('AC-1: shows "Sending" and "3 waiting" on the page of the campaign', async () => {
    const services = await setUp();
    await add(services, 'bea');
    await add(services, 'cleo');
    await open(services);
    await press('Confirm and send');
    await waitFor(() => expect(window.location.hash).toBe(CAMPAIGN));
    expect(await screen.findByText('Sending')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Campaign');
    // After these, the email has its own sender and subject.
    expect(texts(screen.getAllByRole('definition')).slice(0, 4)).toEqual([
      'Sending',
      '3 waiting of 3',
      'Hello {{firstName}}',
      expect.stringMatching(/^Monday, January 5, 2026 at .* by owner@example.com$/),
    ]);
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(services.campaigns.recipients(ID).map(({ id }) => id)).toEqual(['ana', 'bea', 'cleo']);
  });

  it('AC-5: a double press confirms once, and both buttons wait meanwhile', async () => {
    const services = await setUp();
    await open(services);
    const slow = Promise.withResolvers<BusinessDetails>();
    vi.spyOn(services.business, 'get').mockReturnValueOnce(slow.promise);
    const start = vi.spyOn(services.campaigns, 'startAttempt');
    await userEvent.dblClick(button('Confirm and send'));
    expect(screen.getByRole('status').textContent).toMatch(/^Saving the email and its recipients/);
    expect(confirm()).toEqual([false, 'true']);
    expect(button('Refresh review').getAttribute('aria-disabled')).toBe('true');
    await press('Refresh review');
    expect(screen.getByRole('status').textContent).toMatch(/^Saving/);
    slow.resolve(DETAILS);
    expect(await screen.findByText('1 waiting of 1')).toBeTruthy();
    expect(start).toHaveBeenCalledOnce();
  });

  it('does not pull her back when she left meanwhile', async () => {
    const services = await setUp();
    const { unmount } = await open(services);
    const slow = Promise.withResolvers<BusinessDetails>();
    vi.spyOn(services.business, 'get').mockReturnValueOnce(slow.promise);
    await press('Confirm and send');
    unmount();
    window.history.replaceState(null, '', '/#/groups');
    slow.resolve(DETAILS);
    await waitFor(async () =>
      expect(await services.campaigns.getCampaign(ID)).toMatchObject({ status: 'running' }),
    );
    await new Promise((resolve) => setTimeout(resolve));
    expect(window.location.hash).toBe('#/groups');
  });

  it('explains what changed, and leads to the new review', async () => {
    const services = await setUp();
    await open(services);
    await services.business.save({ ...DETAILS, name: 'New Shop' });
    await add(services, 'bea');
    await press('Confirm and send');
    expect(await alert()).toBe(
      'Nothing was saved or sent, because this changed after your review:The business detailsThe recipientsPress “Refresh review” to see the campaign as it is now.',
    );
    // It must not say at the same time that everything is fine.
    expect(screen.getByRole('status').textContent).toBe('');
    expect(await services.campaigns.getDraft(ID)).toBeDefined();
    await press('Refresh review');
    await waitFor(() => expect(facts()[0]).toBe('2 recipients'));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('refuses a review that became too old before the page noticed', async () => {
    const services = await setUp();
    await open(services);
    services.clock.advanceMinutes(16);
    await press('Confirm and send');
    expect(await screen.findByText(/because this review is out of date/)).toBeTruthy();
    expect(await services.campaigns.getDraft(ID)).toBeDefined();
  });

  it('does nothing when the page shows that the review is too old', async () => {
    const services = await setUp();
    await open(services);
    services.clock.advanceMinutes(16);
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await press('Confirm and send');
    expect(await alert()).toMatch(OLD);
    expect(screen.queryByText(/because this review is out of date/)).toBeNull();
  });

  it('AC-5: says when it was confirmed on another device', async () => {
    const services = await setUp();
    await open(services);
    const { review } = await openReview(services, ID);
    await confirmCampaign(services, review!, 'helper@example.com');
    await press('Confirm and send');
    expect(await alert()).toBe(
      'This campaign was already confirmed, perhaps on another device. It is sent only once. Show the campaign',
    );
    expect(showLink().getAttribute('href')).toBe(CAMPAIGN);
  });

  it('says when it was deleted on another device', async () => {
    const services = await setUp();
    await open(services);
    await services.campaigns.removeDraft(ID);
    await press('Confirm and send');
    expect(await alert()).toBe(
      'Nothing was sent, because this campaign was deleted on another device.',
    );
  });

  it('says when preparing was interrupted for too long', async () => {
    const services = await setUp();
    await open(services);
    vi.spyOn(services.campaigns, 'finishAttempt').mockImplementationOnce(async () => {
      services.clock.advanceMinutes(5);
      await services.campaigns.releaseStopped(ID);
      return false;
    });
    await press('Confirm and send');
    expect(await alert()).toMatch(/interrupted for too long, so it is a draft again/);
    expect(screen.queryByRole('link', { name: 'Show the campaign' })).toBeNull();
  });

  it.each([
    ['startAttempt', 'unavailable', /^Nothing was sent, .* still a draft\. .* confirm it again\.$/],
    ['startAttempt', 'resource-exhausted', /^Nothing was sent, .* confirm it again tomorrow\.$/],
    ['changeRecipients', 'unavailable', /^Nothing is sent\. .* draft again after 5 minutes\./],
    ['changeRecipients', 'resource-exhausted', /^Nothing is sent\. .* draft again tomorrow\./],
    ['finishAttempt', 'unavailable', /can still arrive late\. .* draft again after 5 minutes\.$/],
    ['finishAttempt', 'resource-exhausted', /can still arrive late\. .* draft again tomorrow\.$/],
  ] as const)('explains a failed %s (%s)', async (step, code, expected) => {
    const services = await setUp();
    await open(services);
    vi.spyOn(services.campaigns, step).mockRejectedValueOnce(fakeError(code));
    await press('Confirm and send');
    const isLimit = code === 'resource-exhausted';
    expect(await alert()).toContain(isLimit ? 'free limit is used up' : 'internet connection');
    const explanation = screen.getByRole('alert').nextElementSibling!.textContent;
    expect(explanation).toMatch(expected);
    if (isLimit) expect(explanation).not.toContain('5 minutes');
    // A late last step could still confirm it, so there is no promise, but a way to check.
    if (step === 'finishAttempt') {
      expect(document.body.textContent).not.toMatch(/nothing (is|was|has been) sent/i);
      expect(showLink().getAttribute('href')).toBe(CAMPAIGN);
    }
  });

  it('shows next to the button that it is saving, and reads it out only once', async () => {
    const services = await setUp();
    await open(services);
    const slow = Promise.withResolvers<BusinessDetails>();
    vi.spyOn(services.business, 'get').mockReturnValueOnce(slow.promise);
    await press('Confirm and send');
    const shown = button('Confirm and send').parentElement!.nextElementSibling!;
    expect(shown.textContent).toMatch(/^Saving .* Please keep this page open\.$/);
    expect(shown.getAttribute('aria-hidden')).toBe('true');
    expect(screen.getByRole('status').textContent).toBe(shown.textContent);
    slow.resolve(DETAILS);
    expect(await screen.findByText('1 waiting of 1')).toBeTruthy();
  });

  it('AC-3: can be reviewed and confirmed again 5 minutes after it stopped', async () => {
    const services = await setUp();
    await open(services);
    stopAfter(services, 2);
    await press('Confirm and send');
    await alert();
    services.campaigns.stepsLeft = Infinity;
    expect(await services.campaigns.runningCounts()).toEqual([]);

    await press('Confirm and send');
    await waitFor(async () => expect(await alert()).toMatch(/^This campaign is already being/));
    await press('Refresh review');
    expect(await screen.findByText(/^Being prepared/)).toBeTruthy();
    services.clock.advanceMinutes(5);
    await press('Check again');
    await waitFor(() => expect(confirm()).toEqual(READY));
    await press('Confirm and send');
    expect(await screen.findByText('1 waiting of 1')).toBeTruthy();
  });

  it.each([
    ['unavailable', /^The status of this campaign could not be read, so it may already be/],
    ['resource-exhausted', /^Today's free limit is used up\. The status of this campaign could/],
  ])('does not guess when the status cannot be read either (%s)', async (code, expected) => {
    const services = await setUp();
    await open(services);
    services.campaigns.problem = fakeError(code);
    services.campaigns.losesAnswer = true;
    stopAfter(services, 3);
    await press('Confirm and send');
    expect(await alert()).toMatch(expected);
    expect(screen.getByRole('status').textContent).toBe('');
    expect(showLink().getAttribute('href')).toBe(CAMPAIGN);
  });

  describe('when another device confirmed meanwhile, and the connection is lost', () => {
    const confirmElsewhere = async (services: Fakes) => {
      const { review } = await openReview(services, ID);
      const result = await confirmCampaign(services, review!, 'helper@example.com');
      expect(result).toEqual({ status: 'confirmed' });
    };
    const expectNothingFalse = async (services: Fakes) => {
      await alert();
      services.campaigns.stepsLeft = Infinity;
      expect(await services.campaigns.getCampaign(ID)).toMatchObject({ status: 'running' });
      expect(document.body.textContent).not.toMatch(
        /nothing (is|was|has been) sent|is not confirmed/i,
      );
    };

    it('does not say that nothing is sent when the other one was faster', async () => {
      const services = await setUp();
      await open(services);
      const { campaigns } = services;
      const start = campaigns.startAttempt.bind(campaigns);
      vi.spyOn(campaigns, 'startAttempt').mockImplementationOnce(async (...values) => {
        await confirmElsewhere(services);
        // This step still gets its answer, but reading the status afterwards fails.
        campaigns.stepsLeft = 1;
        return start(...values);
      });
      await press('Confirm and send');
      await expectNothingFalse(services);
    });

    it('does not say that nothing is sent when this device slept for 5 minutes', async () => {
      const services = await setUp();
      await open(services);
      const { campaigns } = services;
      vi.spyOn(campaigns, 'changeRecipients').mockImplementationOnce(async () => {
        services.clock.advanceMinutes(5);
        await confirmElsewhere(services);
        throw campaigns.problem;
      });
      await press('Confirm and send');
      await expectNothingFalse(services);
    });
  });

  it('explains when the campaign cannot be checked again, and forgets that afterwards', async () => {
    const services = await setUp();
    await open(services);
    services.suppressions.offline = true;
    await press('Confirm and send');
    expect(await alert()).toContain('internet connection');
    // Another device may have confirmed it since the review was read.
    expect(screen.getByRole('status').textContent).toBe('');
    services.suppressions.offline = false;
    await press('Refresh review');
    await waitFor(() => expect(confirm()).toEqual(READY));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('EC-044 AC-6: names the problem while a campaign cannot be sent, and not afterwards', async () => {
    const services = await setUp();
    const { review } = await openReview(services, ID);
    await confirmCampaign(services, review!, 'owner@example.com');
    services.campaigns.stopSending(ID, 'damaged-pictures');
    show(services);
    expect(await alert()).toBe(
      'Sending has stopped, because a picture of this campaign is missing or damaged. Nobody gets the email without its pictures, so the remaining customers keep waiting. Ask the person who set up this tool for help.',
    );
    expect(texts(screen.getAllByRole('definition')).slice(0, 2)).toEqual([
      'Sending',
      '1 waiting of 1',
    ]);
    cleanup();
    services.campaigns.endSending(ID, { total: 1, sent: 1, failed: 0, uncertain: 0, skipped: 0 });
    show(services);
    expect(await screen.findByText('Finished')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('EC-027: shows a finished campaign without anything to change', async () => {
    const services = await setUp();
    const { review } = await openReview(services, ID);
    await confirmCampaign(services, review!, 'owner@example.com');
    services.campaigns.endSending(ID, { total: 4, sent: 2, failed: 1, uncertain: 1, skipped: 0 });
    show(services);
    expect(await screen.findByText('Finished')).toBeTruthy();
    expect(texts(screen.getAllByRole('definition')).slice(0, 2)).toEqual([
      'Finished',
      '2 sent of 4',
    ]);
    expect(screen.queryByRole('button', { name: 'Confirm and send' })).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('EC-027: says that another device confirmed the campaign, and that it is finished', async () => {
    const services = await setUp();
    await open(services);
    const { review } = await openReview(services, ID);
    await confirmCampaign(services, review!, 'helper@example.com');
    services.campaigns.endSending(ID, { total: 1, sent: 1, failed: 0, uncertain: 0, skipped: 0 });
    await press('Confirm and send');
    expect(await alert()).toBe(
      'This campaign was already confirmed, perhaps on another device, and is finished. Show the campaign',
    );
    expect(showLink().getAttribute('href')).toBe(CAMPAIGN);
  });

  it('EC-027: does not say that a finished campaign was sent when nobody got an email', async () => {
    const services = await setUp();
    await open(services);
    const { review } = await openReview(services, ID);
    await confirmCampaign(services, review!, 'helper@example.com');
    services.campaigns.endSending(ID, { total: 1, sent: 0, failed: 1, uncertain: 0, skipped: 0 });
    await press('Confirm and send');
    const shown = await alert();
    expect(shown).toContain('already confirmed');
    expect(shown).not.toContain('confirmed and sent');
  });

  it('shows a confirmed campaign instead of its review', async () => {
    const services = await setUp();
    const { review } = await openReview(services, ID);
    await confirmCampaign(services, review!, 'owner@example.com');
    show(services);
    expect(await screen.findByText('1 waiting of 1')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Confirm and send' })).toBeNull();
  });
});

describe('EC-023: refreshing and failures', () => {
  it('shows no numbers after a failed read, and can try again', async () => {
    const services = await setUp();
    services.suppressions.offline = true;
    show(services);
    expect((await screen.findByRole('alert')).textContent).toContain('internet connection');
    expect(screen.queryByRole('button', { name: 'Confirm and send' })).toBeNull();
    expect(facts()).toEqual([]);
    expect(screen.getByRole('status').textContent).toBe('');
    services.suppressions.offline = false;
    await press('Try again');
    await waitFor(() => expect(confirm()).toEqual(READY));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('hides the old review while it reads, and starts once when it is pressed twice', async () => {
    const services = await setUp();
    await open(services);
    const slow = Promise.withResolvers<BusinessDetails>();
    const read = vi.spyOn(services.business, 'get').mockReturnValue(slow.promise);
    await press('Refresh review');
    expect(screen.getByRole('status').textContent).toMatch(/^Checking the campaign/);
    expect(screen.queryByRole('button', { name: 'Confirm and send' })).toBeNull();
    expect(button('Refresh review').getAttribute('aria-disabled')).toBe('true');
    expect(document.activeElement).toBe(button('Refresh review'));
    await press('Refresh review');
    await act(async () => {
      slow.resolve({ ...DETAILS, name: 'New Shop' });
      await slow.promise;
    });
    await waitFor(() => expect(facts()[1]).toBe('New Shop <sender@example.com>'));
    expect(read).toHaveBeenCalledOnce();
  });

  it('never shows a late review after the campaign was changed', async () => {
    const services = await setUp();
    const late = Promise.withResolvers<BusinessDetails>();
    const read = vi.spyOn(services.business, 'get').mockReturnValueOnce(late.promise);
    show(services);
    // The first review, and not the second one, must get the late answer.
    await waitFor(() => expect(read).toHaveBeenCalledOnce());
    expect(screen.getByText(/^Checking the campaign/)).toBeTruthy();
    const goTo = (hash: string) =>
      act(() => {
        window.history.replaceState(null, '', `/${hash}`);
        window.dispatchEvent(new HashChangeEvent('hashchange'));
      });
    goTo(CAMPAIGN);
    await userEvent.type(await screen.findByRole('textbox', { name: 'Campaign name' }), ' 2');
    await press('Review');
    expect(await screen.findByRole('heading', { name: 'May sale 2' })).toBeTruthy();
    expect(window.location.hash).toBe(REVIEW);
    await act(async () => {
      late.resolve(DETAILS);
      await late.promise;
      // The fakes use only promises, and all of those come before the next timer.
      await new Promise((resolve) => setTimeout(resolve));
    });
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('May sale 2');
  });
});
