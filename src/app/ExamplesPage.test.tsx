// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { fakeServices } from '../adapters/fakes/fake-services.ts';
import { STARTER_TEMPLATES } from '../modules/templates/starter-templates.ts';
import { Panel } from './Panel.tsx';

beforeEach(() => window.history.replaceState(null, '', '/#/templates'));
afterEach(cleanup);

const open = () => {
  const services = fakeServices();
  // Every new template needs its own ID.
  let count = 0;
  services.randomBytes = (length) => new Uint8Array(length).fill((count += 1));
  render(<Panel address="owner@example.com" services={services} />);
  return services;
};
/** Changing the address in jsdom reports it later, so the test reports it itself. */
const goTo = (hash: string) =>
  act(() => {
    window.history.replaceState(null, '', `/${hash}`);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  });
const heading = () => screen.getByRole('heading', { level: 1 }).textContent;
const currentMenuItem = () =>
  within(screen.getByRole('navigation', { name: 'Menu' })).getByRole('link', { current: 'page' })
    .textContent;
const field = (name: string) => screen.getByRole<HTMLInputElement>('textbox', { name });
const save = () => userEvent.click(screen.getByRole('button', { name: 'Save' }));
const promotion = STARTER_TEMPLATES[1]!.content;

it('EC-019 AC-1: leads from Templates to the four examples', async () => {
  open();
  const start = await screen.findByRole('link', { name: 'Start from an example' });
  expect(start.getAttribute('href')).toBe('#/templates/examples');

  goTo('#/templates/examples');
  expect(heading()).toBe('Start from an example');
  expect(currentMenuItem()).toBe('Templates');
  const links = within(screen.getByRole('list', { name: 'Examples' })).getAllByRole('link');
  expect(links.map((link) => [link.textContent, link.getAttribute('href')])).toEqual([
    ['Announcement', '#/templates/examples/announcement'],
    ['Promotion', '#/templates/examples/promotion'],
    ['New product', '#/templates/examples/new-product'],
    ['Loyalty thank-you', '#/templates/examples/loyalty-thank-you'],
  ]);
  const back = screen.getByRole('link', { name: 'Back to Templates' });
  expect(back.getAttribute('href')).toBe('#/templates');
});

it('EC-019 AC-2: opens an example in the editor, and saves it as her own template', async () => {
  const services = open();
  goTo('#/templates/examples/promotion');
  expect(heading()).toBe('New template');
  expect(currentMenuItem()).toBe('Templates');
  expect(field('Subject').value).toBe(promotion.subject);
  expect(field('Heading (optional)').value).toBe(promotion.heading);
  expect(field('Text').value).toBe(promotion.text);
  expect(await services.templates.list()).toEqual([]);

  await save();
  expect(window.location.hash).toBe('#/templates');
  expect(await services.templates.list()).toEqual([
    { ...promotion, id: '01'.repeat(16), updatedAt: services.clock.now() },
  ]);
});

it('EC-019 AC-3: keeps the example as it was, and saves it twice as two templates', async () => {
  const services = open();
  goTo('#/templates/examples/promotion');
  await userEvent.clear(field('Subject'));
  await userEvent.type(field('Subject'), 'Summer sale');
  await save();
  goTo('#/templates');
  goTo('#/templates/examples/promotion');
  expect(field('Subject').value).toBe(promotion.subject);
  await save();
  const saved = await services.templates.list();
  expect(saved.map(({ name, subject }) => [name, subject]).sort()).toEqual(
    [
      ['Promotion', 'Summer sale'],
      ['Promotion', promotion.subject],
    ].sort(),
  );
});

it('EC-019: shows the right content when the address changes from one editor to another', () => {
  open();
  goTo('#/templates/examples/promotion');
  goTo('#/templates/examples/announcement');
  expect(field('Template name').value).toBe('Announcement');
  goTo('#/templates/new');
  expect(field('Template name').value).toBe('');
});

it.each(['#/templates/examples/', '#/templates/examples/holiday'])(
  'EC-019: has no example at "%s"',
  (hash) => {
    open();
    goTo(hash);
    expect(heading()).toBe('Page not found');
  },
);
