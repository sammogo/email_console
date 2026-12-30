// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it } from 'vitest';
import { fakeServices } from '../adapters/fakes/fake-services.ts';
import type { FrozenContent } from '../modules/campaigns/confirm.ts';
import { newCounts } from '../modules/campaigns/counts.ts';
import { createDraft, EMPTY_DRAFT } from '../modules/campaigns/drafts.ts';
import type { TemplatePicture } from '../modules/templates/pictures.ts';
import { EMPTY_TEMPLATE } from '../modules/templates/templates.ts';
import { EditCampaignPage } from './CampaignPage.tsx';
import { pictureAddress } from './picture-address.ts';

type Fakes = ReturnType<typeof fakeServices>;
const ID = 'one';
const OWNER = 'owner@example.com';
const picture = (content: number, position: TemplatePicture['position']): TemplatePicture => ({
  ...{ data: new Uint8Array([content]), type: 'image/jpeg', width: 10, height: 10 },
  ...{ alt: `Picture ${content}`, position },
});
const ROSE = picture(1, 'above');
const TULIP = picture(2, 'below');

afterEach(cleanup);

/** A finished campaign. */
const setUp = async (pictures: TemplatePicture[] = [], change: Partial<FrozenContent> = {}) => {
  const services = fakeServices();
  const { campaigns, templates, clock } = services;
  const template = {
    ...EMPTY_TEMPLATE,
    ...{ name: 'News', subject: 'Hello {{firstName}}', text: 'We have <b>news</b>.' },
    ...{ buttonLabel: 'Shop', buttonUrl: 'https://example.com/sale', updatedAt: clock.now() },
  };
  await templates.add({ ...template, id: 'spring' }, pictures);
  const draft = { ...EMPTY_DRAFT, name: 'May sale', templateId: 'spring' };
  await createDraft(services, { id: ID, createdBy: OWNER }, draft);
  await campaigns.startAttempt(ID, 'a', () => true);
  await campaigns.savePictures(ID, 'a', pictures);
  await campaigns.finishAttempt(ID, 'a', {
    ...{ template, counts: newCounts(1), pictureCount: pictures.length, confirmedBy: OWNER },
    details: { name: 'Example Shop', address: '1 Main Street', email: '', phone: '555-0100' },
    ...change,
  });
  campaigns.endSending(ID, { ...newCounts(1), sent: 1 });
  return services;
};
const open = async (services: Fakes) => {
  services.campaigns.reads = 0;
  render(<EditCampaignPage services={services} account={OWNER} id={ID} />);
  await act(async () => {
    for (let turn = 0; turn < 20; turn++) await Promise.resolve();
  });
};
const email = () => within(screen.getByRole('region', { name: 'Email of this campaign' }));
const html = () => email().getByTitle('Email preview').getAttribute('srcdoc')!;
const incomplete = () => email().queryByText(/^A part of the saved email is missing or damaged/);

it.each([
  [
    'changed',
    async ({ templates }: Fakes) => {
      const changed = (await templates.get('spring'))!;
      await templates.replace({ ...changed, subject: 'Other', text: 'Other words' }, []);
    },
  ],
  ['deleted', ({ templates }: Fakes) => templates.remove('spring')],
])(
  'EC-033 AC-3: shows the email as it was sent after its template was %s',
  async (_name, change) => {
    const services = await setUp([ROSE, TULIP]);
    await change(services);
    const before = services.templates.reads;
    await open(services);
    expect(
      email()
        .getAllByRole('definition')
        .map(({ textContent }) => textContent),
    ).toEqual(['Example Shop', 'Hello Ana']);
    const shown = html();
    expect(shown).toContain('We have &lt;b&gt;news&lt;/b&gt;.');
    expect(shown).toContain('1 Main Street');
    expect(shown).not.toContain('Other');
    const places = [pictureAddress(ROSE), 'We have', pictureAddress(TULIP)].map((part) =>
      shown.indexOf(part),
    );
    expect(places).toEqual(places.toSorted((a, b) => a - b));
    expect(places[0]).toBeGreaterThan(0);
    expect(incomplete()).toBeNull();
    // The campaign twice and its own pictures.
    expect(services.campaigns.reads).toBe(4);
    expect(services.templates.reads).toBe(before);
  },
);

it('EC-033 AC-3: the shown email cannot run anything, and none of its links work', async () => {
  await open(await setUp());
  const frame = email().getByTitle('Email preview');
  expect(frame.getAttribute('sandbox')).toBe('allow-same-origin');
  expect(html()).not.toContain('href=');
});

it('EC-033 AC-3: shows the email as on a phone or a computer', async () => {
  await open(await setUp());
  const width = () => email().getByTitle('Email preview').parentElement!.style.width;
  expect(width()).toBe('375px');
  await userEvent.click(email().getByRole('radio', { name: 'Computer' }));
  expect(width()).toBe('600px');
});

it('EC-033 AC-1: shows the finish date on the page of a finished campaign', async () => {
  const services = await setUp();
  await open(services);
  const at = services.clock
    .now()
    .toLocaleString('en-US', { dateStyle: 'full', timeStyle: 'short' });
  const facts = () =>
    [...document.querySelectorAll('dl[aria-label="Campaign"] > *')].map((one) => one.textContent);
  expect(facts().slice(-4)).toEqual(['Confirmed', `${at} by ${OWNER}`, 'Finish date', at]);
  cleanup();
  delete services.campaigns.frozen(ID)!.finishedAt;
  await open(services);
  expect(facts().at(-1)).toBe('Unknown, because it was not saved');
});

it('EC-033: shows the rest of the email when a picture is missing, and says so', async () => {
  const services = await setUp([ROSE], { pictureCount: 2 });
  await open(services);
  expect(html()).toContain(pictureAddress(ROSE));
  expect(incomplete()).toBeTruthy();
});

it('EC-033: does not look complete while the pictures cannot be read, and can try again', async () => {
  const services = await setUp([ROSE]);
  const read = services.campaigns.getPictures.bind(services.campaigns);
  services.campaigns.getPictures = () => Promise.reject(new Error('lost'));
  await open(services);
  expect(email().getByRole('alert')).toBeTruthy();
  expect(email().queryByTitle('Email preview')).toBeNull();
  services.campaigns.getPictures = read;
  await userEvent.click(email().getByRole('button', { name: 'Try again' }));
  expect(html()).toContain(pictureAddress(ROSE));
});

it('EC-033: still shows the numbers when the saved email is damaged', async () => {
  const services = await setUp();
  Object.assign(services.campaigns.frozen(ID)!, { details: {} });
  await open(services);
  expect(
    email().getByText(/^The email cannot be shown, because its saved copy is damaged/),
  ).toBeTruthy();
  expect(email().queryByTitle('Email preview')).toBeNull();
  expect(screen.getByText('All emails were sent.')).toBeTruthy();
});
