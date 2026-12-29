// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeError } from '../adapters/fakes/fake-error.ts';
import { fakeServices } from '../adapters/fakes/fake-services.ts';
import { addCustomer } from '../modules/contacts/customers.ts';
import { createTemplate, EMPTY_TEMPLATE } from '../modules/templates/templates.ts';
import { Panel } from './Panel.tsx';

const SPRING = `#/templates/${'a'.repeat(32)}`;

beforeEach(() => {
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

/** Opens the list and then the template "Spring news", so that the Back button has a target. */
const open = async () => {
  const services = fakeServices();
  await createTemplate(services, 'a'.repeat(32), {
    ...EMPTY_TEMPLATE,
    name: 'Spring news',
    subject: 'Hello',
    text: 'Hi',
  });
  window.history.pushState(null, '', '/#/templates');
  window.history.pushState(null, '', `/${SPRING}`);
  render(<Panel address="owner@example.com" services={services} />);
  await screen.findByRole('button', { name: 'Save' });
  return services;
};
const heading = () => screen.getByRole('heading', { level: 1 }).textContent;
const text = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Text' });
const change = () => userEvent.type(text(), '!');
const follow = (name: string) => userEvent.click(screen.getByRole('link', { name }));
const press = (name: string) => userEvent.click(screen.getByRole('button', { name }));
const question = () => screen.queryByRole('dialog', { name: 'Discard your changes?' });
/** Waits until the browser has changed the address and told the page. */
const travel = async (move: () => void) => {
  const done = new Promise((resolve) => {
    window.addEventListener('hashchange', resolve, { once: true });
  });
  await act(async () => {
    move();
    await done;
  });
};
const goBack = () => travel(() => window.history.back());
const closeTab = () => {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented ? 'warns' : 'closes';
};

describe('EC-016 AC-6: leaving with unsaved changes', () => {
  it.each(['Customers', 'Templates', 'Cancel'])('asks at the link "%s"', async (name) => {
    await open();
    await change();
    await follow(name);
    expect(question()!.textContent).toContain('Your changes are not saved yet.');
    expect(window.location.hash).toBe(SPRING);
    await press('Keep editing');
    expect(question()).toBeNull();
    expect(text().value).toBe('Hi!');
    expect(window.location.hash).toBe(SPRING);

    await follow(name);
    await press('Discard changes');
    expect(question()).toBeNull();
    expect(heading()).toBe(name === 'Cancel' ? 'Templates' : name);
    expect(window.location.hash).toBe(name === 'Customers' ? '#/customers' : '#/templates');
  });

  it('asks at the Back button, each time, and restores the address', async () => {
    const services = await open();
    await change();
    await goBack();
    expect(question()).toBeTruthy();
    expect(text().value).toBe('Hi!');
    await press('Keep editing');
    expect(question()).toBeNull();
    expect(text().value).toBe('Hi!');
    expect(window.location.hash).toBe(SPRING);

    await goBack();
    await press('Discard changes');
    expect(question()).toBeNull();
    expect(heading()).toBe('Templates');
    expect(window.location.hash).toBe('#/templates');
    expect((await services.templates.list())[0]!.text).toBe('Hi');
  });

  it('stops asking when she returns with the Forward button', async () => {
    await open();
    await change();
    await goBack();
    await travel(() => window.history.forward());
    expect(question()).toBeNull();
    expect(text().value).toBe('Hi!');
  });

  it('asks before signing out, and signs out only after discarding', async () => {
    const { access } = await open();
    const signOut = vi.spyOn(access, 'signOut').mockRejectedValueOnce(fakeError('unavailable'));
    await change();
    await press('Sign out');
    await press('Keep editing');
    expect(signOut).not.toHaveBeenCalled();

    await press('Sign out');
    await press('Discard changes');
    // It failed, so nothing is lost and the question is still there.
    expect(within(question()!).getByRole('alert').textContent).toContain('internet connection');
    expect(text().value).toBe('Hi!');
    await press('Discard changes');
    expect(signOut).toHaveBeenCalledTimes(2);
    expect(question()).toBeNull();
  });

  it('shows the warning of the browser when the tab is closed', async () => {
    await open();
    expect(closeTab()).toBe('closes');
    await change();
    expect(closeTab()).toBe('warns');
  });

  it('also protects a template that was deleted on another device', async () => {
    const services = await open();
    await services.templates.remove('a'.repeat(32));
    await press('Save');
    await follow('Customers');
    expect(question()).toBeTruthy();
  });

  it('closes the question when a save finishes meanwhile, and goes where she wanted', async () => {
    const services = await open();
    const saving = Promise.withResolvers<boolean>();
    vi.spyOn(services.templates, 'replace').mockReturnValue(saving.promise);
    window.history.replaceState(null, '', '/#/groups');
    window.history.pushState(null, '', `/${SPRING}`);
    await change();
    await press('Save');
    await goBack();
    expect(question()).toBeTruthy();
    await act(async () => {
      saving.resolve(true);
      await saving.promise;
    });
    expect(question()).toBeNull();
    expect(heading()).toBe('Groups');
    expect(window.location.hash).toBe('#/groups');
  });
});

describe('EC-016 AC-6: something slow finishes after she left the screen', () => {
  const ID = 'a'.repeat(32);
  const openAt = (address: string, services: ReturnType<typeof fakeServices>) => {
    window.history.replaceState(null, '', '/#/templates/new');
    window.history.pushState(null, '', `/${address}`);
    render(<Panel address="owner@example.com" services={services} />);
  };
  /** Makes the next call of a store wait, and returns what lets it finish. */
  const hold = <T extends object>(store: T, name: keyof T & string) => {
    const held = Promise.withResolvers<void>();
    const finished = Promise.withResolvers<void>();
    const real = (store[name] as (...values: unknown[]) => Promise<unknown>).bind(store);
    Object.assign(store, {
      [name]: async (...values: unknown[]) => {
        await held.promise;
        const result = await real(...values);
        finished.resolve();
        return result;
      },
    });
    return () =>
      act(async () => {
        held.resolve();
        await finished.promise;
        // Time for a wrong change of the address to happen.
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
  };
  const typeDraft = () =>
    userEvent.type(screen.getByRole('textbox', { name: 'Template name' }), 'Draft');
  const expectDraft = () => {
    expect(question()).toBeNull();
    expect(window.location.hash).toBe('#/templates/new');
    expect(screen.getByDisplayValue('Draft')).toBeTruthy();
  };

  it('a copy does not pull her away, and is still saved', async () => {
    const services = fakeServices();
    const content = { ...EMPTY_TEMPLATE, name: 'Spring news', subject: 'Hello', text: 'Hi' };
    await createTemplate(services, ID, content);
    openAt('#/templates', services);
    await screen.findByText('Spring news');
    const finish = hold(services.templates, 'add');
    await press('Copy Spring news');
    await travel(() => screen.getByRole('link', { name: 'New template' }).click());
    await typeDraft();
    await finish();
    expectDraft();
    const names = (await services.templates.list()).map(({ name }) => name);
    expect(names).toEqual(['Spring news', 'Spring news (copy)']);
  });

  const openCustomer = async () => {
    const services = fakeServices();
    const typed = { email: 'ana@example.com', firstName: 'Ana', lastName: '' };
    await addCustomer(services, typed);
    const id = await services.sha256('ana@example.com');
    openAt(`#/customers/${id}/edit`, services);
    await screen.findByRole('button', { name: 'Save' });
    return { services, id };
  };

  it('a customer save does not pull her away, and is still saved', async () => {
    const { services, id } = await openCustomer();
    await userEvent.type(screen.getByLabelText('First name (optional)'), 'bel');
    const finish = hold(services.customers, 'edit');
    await press('Save');
    await goBack();
    await typeDraft();
    await finish();
    expectDraft();
    expect((await services.customers.get(id))?.firstName).toBe('Anabel');
  });

  it('deleting a customer does not pull her away', async () => {
    const { services, id } = await openCustomer();
    const finish = hold(services.customers, 'remove');
    await press('Delete customer');
    await press('Delete');
    await goBack();
    await typeDraft();
    await finish();
    expectDraft();
    expect(await services.customers.get(id)).toBeUndefined();
  });

  it('deleting a group does not pull her away', async () => {
    const services = fakeServices();
    await services.groups.add({ id: ID, name: 'Loyal customers' });
    openAt(`#/groups/${ID}`, services);
    await screen.findByRole('button', { name: 'Delete group' });
    const finish = hold(services.groups, 'remove');
    await press('Delete group');
    await press('Delete');
    await goBack();
    await typeDraft();
    await finish();
    expectDraft();
    expect(await services.groups.list()).toEqual([]);
  });
});

describe('EC-016 AC-6: asking nothing', () => {
  it('when nothing was changed', async () => {
    await open();
    await follow('Customers');
    // jsdom follows a link itself, as a browser does.
    await vi.waitFor(() => expect(heading()).toBe('Customers'));
    expect(question()).toBeNull();
  });

  it('when a change was taken back', async () => {
    await open();
    await change();
    await userEvent.type(text(), '{Backspace}');
    await goBack();
    expect(question()).toBeNull();
    expect(heading()).toBe('Templates');
    expect(closeTab()).toBe('closes');
  });

  it('just after saving', async () => {
    await open();
    await change();
    await press('Save');
    await vi.waitFor(() => expect(heading()).toBe('Templates'));
    expect(question()).toBeNull();
    expect(closeTab()).toBe('closes');
  });

  it.each(['ctrlKey', 'metaKey', 'shiftKey'])(
    'when a link opens another tab or window (%s)',
    async (key) => {
      await open();
      await change();
      const click = new MouseEvent('click', { bubbles: true, cancelable: true, [key]: true });
      // Only the panel's own listener matters here, so the test stops the link afterwards.
      let stopped: boolean | undefined;
      window.addEventListener(
        'click',
        (event) => {
          stopped = event.defaultPrevented;
          event.preventDefault();
        },
        { once: true },
      );
      act(() => {
        screen.getByRole('link', { name: 'Customers' }).dispatchEvent(click);
      });
      expect(stopped).toBe(false);
      expect(question()).toBeNull();
    },
  );
});
