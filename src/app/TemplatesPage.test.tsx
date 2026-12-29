// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fakeError } from '../adapters/fakes/fake-error.ts';
import { fakeServices } from '../adapters/fakes/fake-services.ts';
import { createTemplate, EMPTY_TEMPLATE } from '../modules/templates/templates.ts';
import { TemplatesPage } from './TemplatesPage.tsx';

beforeEach(() => {
  window.history.replaceState(null, '', '/#/templates');
  // jsdom does not have these two functions of the browser.
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
    this.dispatchEvent(new Event('close'));
  };
});
afterEach(cleanup);

const content = { ...EMPTY_TEMPLATE, subject: 'Hello', text: 'Hi' };
const open = async (...names: string[]) => {
  const services = fakeServices();
  for (const name of names) await createTemplate(services, name, { ...content, name });
  render(<TemplatesPage services={services} />);
  await screen.findByRole('link', { name: 'New template' });
  return services;
};
const rows = () =>
  within(screen.getByRole('list', { name: 'Templates' }))
    .getAllByRole('link')
    .map((link) => [link.textContent, link.getAttribute('href')]);
const press = (name: string) => userEvent.click(screen.getByRole('button', { name }));
const confirm = (name: string) =>
  userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name }));
const alert = () => screen.getByRole('alert').textContent;

it('EC-016 AC-1: explains an empty list, and leads to a new template', async () => {
  await open();
  expect(screen.getByText(/^There are no templates yet/)).toBeTruthy();
  expect(screen.queryByRole('list')).toBeNull();
  const link = screen.getByRole('link', { name: 'New template' });
  expect(link.getAttribute('href')).toBe('#/templates/new');
});

it('EC-016 AC-1: lists the templates by name, with one read for each', async () => {
  const services = await open('Summer', 'autumn', 'Spring');
  expect(rows()).toEqual([
    ['autumnHello', '#/templates/autumn'],
    ['SpringHello', '#/templates/Spring'],
    ['SummerHello', '#/templates/Summer'],
  ]);
  expect(services.templates.reads).toBe(3);
});

it('EC-016 AC-2: copies a template and opens the copy', async () => {
  const services = await open('Spring');
  await press('Copy Spring');
  const copyId = '01'.repeat(16);
  expect(window.location.hash).toBe(`#/templates/${copyId}`);
  expect(await services.templates.get(copyId)).toMatchObject({ ...content, name: 'Spring (copy)' });
  expect(await services.templates.get('Spring')).toMatchObject({ ...content, name: 'Spring' });
});

it('EC-016 AC-2: makes one copy when it is repeated after a lost reply', async () => {
  const services = await open('Spring');
  const { templates } = services;
  const realAdd = templates.add.bind(templates);
  vi.spyOn(templates, 'add').mockImplementationOnce(async (...content) => {
    await realAdd(...content);
    throw fakeError('unavailable');
  });
  await press('Copy Spring');
  expect(alert()).toContain('internet connection');
  expect(window.location.hash).toBe('#/templates');
  await press('Copy Spring');
  expect(window.location.hash).toBe(`#/templates/${'01'.repeat(16)}`);
  const names = (await templates.list()).map(({ name }) => name);
  expect(names).toEqual(['Spring', 'Spring (copy)']);
});

it('EC-016: explains that a template to copy was deleted meanwhile', async () => {
  const services = await open('Spring');
  await services.templates.remove('Spring');
  await press('Copy Spring');
  expect(alert()).toBe('Nothing was copied. This template was deleted on another device.');
  expect(window.location.hash).toBe('#/templates');
});

it('EC-016 AC-3: deletes only the chosen template, after confirming', async () => {
  const services = await open('Spring', 'Summer');
  await press('Delete Spring');
  expect(screen.getByRole('dialog', { name: 'Delete template?' }).textContent).toContain(
    'Spring will be deleted. This cannot be undone.',
  );
  await confirm('Cancel');
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(rows()).toHaveLength(2);

  await press('Delete Spring');
  await confirm('Delete');
  expect(rows()).toEqual([['SummerHello', '#/templates/Summer']]);
  expect((await services.templates.list()).map(({ id }) => id)).toEqual(['Summer']);
  await press('Delete Summer');
  await confirm('Delete');
  expect(screen.getByText(/^There are no templates yet/)).toBeTruthy();
});

it('EC-016 AC-3: keeps the template when deleting fails, without an older message', async () => {
  const services = await open('Spring');
  services.templates.offline = true;
  await press('Copy Spring');
  expect(alert()).toContain('internet connection');
  await press('Delete Spring');
  expect(screen.queryByRole('alert')).toBeNull();
  await confirm('Delete');
  expect(alert()).toContain('internet connection');
  expect(rows()).toHaveLength(1);
});

it('EC-040: the list shows a template with pictures without reading them', async () => {
  const services = fakeServices();
  await createTemplate(services, 'one', { ...content, name: 'Spring' }, [
    {
      data: new Uint8Array([1]),
      type: 'image/jpeg',
      width: 10,
      height: 10,
      alt: 'A rose',
      position: 'above',
    },
  ]);
  render(<TemplatesPage services={services} />);
  await screen.findByRole('link', { name: /Spring/ });
  expect([services.templates.reads, services.templates.pictureReads]).toEqual([1, 0]);
});

it('can try again when the templates could not be read', async () => {
  const services = fakeServices();
  await createTemplate(services, 'one', { ...content, name: 'Spring' });
  services.templates.offline = true;
  render(<TemplatesPage services={services} />);
  expect((await screen.findByRole('alert')).textContent).toContain('internet connection');
  services.templates.offline = false;
  await press('Try again');
  expect(rows()).toHaveLength(1);
});
