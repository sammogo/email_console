// @vitest-environment jsdom
import { act, cleanup, render, renderHook, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeAccess } from '../adapters/fakes/fake-access.ts';
import { fakeError } from '../adapters/fakes/fake-error.ts';
import { fakeServices } from '../adapters/fakes/fake-services.ts';
import { controlCampaign } from '../modules/campaigns/control.ts';
import { newCounts } from '../modules/campaigns/counts.ts';
import { createDraft, EMPTY_DRAFT } from '../modules/campaigns/drafts.ts';
import { EMPTY_TEMPLATE } from '../modules/templates/templates.ts';
import { App } from './App.tsx';
import { useKeptFocus } from './use-kept-focus.ts';

const OWNER = 'owner@example.com';
const wait = (time = 200) => act(() => new Promise((resolve) => setTimeout(resolve, time)));
const focused = () => document.activeElement;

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
afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  window.history.replaceState(null, '', '/');
});

describe('EC-037 AC-7: when the element with the focus is removed', () => {
  const start = (html: string) => {
    document.body.innerHTML = html;
    return renderHook(() => useKeptFocus());
  };
  const one = (id: string) => document.getElementById(id)!;
  const PAGE = `
    <nav><a id="menu" href="#/">Menu</a></nav>
    <main>
      <h1 id="title" tabindex="-1">Title</h1>
      <section id="section">
        <p id="text">Text</p> and more
        <div id="box"><button id="pressed">Press</button></div>
      </section>
      <input id="other" />
    </main>`;

  it('goes to what was in front of it', async () => {
    start(PAGE);
    one('pressed').focus();
    one('box').remove();
    await wait();
    expect(focused()).toBe(one('text'));
    expect(one('text').getAttribute('tabindex')).toBe('-1');
  });

  it('goes to what it was in when nothing was in front of it', async () => {
    start(PAGE);
    one('pressed').focus();
    one('pressed').remove();
    await wait();
    expect(focused()).toBe(one('box'));
  });

  it('goes further when that place is removed too, at once or a moment later', async () => {
    start(PAGE);
    one('pressed').focus();
    one('box').remove();
    one('text').remove();
    await wait(20);
    one('section').remove();
    await wait();
    expect(focused()).toBe(one('title'));
  });

  it('skips what cannot have the focus', async () => {
    start(
      '<main><h1 id="title" tabindex="-1">Title</h1><p id="text">Text</p><button disabled>No</button><button id="pressed">Press</button></main>',
    );
    one('pressed').focus();
    one('pressed').remove();
    await wait();
    expect(focused()).toBe(one('text'));

    document.body.innerHTML =
      '<main><div id="box"><button disabled>No</button><button id="pressed">Press</button></div></main>';
    one('pressed').focus();
    one('pressed').remove();
    await wait();
    expect(focused()).toBe(one('box'));
  });

  it('goes to the heading when the button was outside the main part or directly in it', async () => {
    start(PAGE);
    one('menu').focus();
    one('menu').remove();
    await wait();
    expect(focused()).toBe(one('title'));

    document.body.innerHTML =
      '<main><button id="first">Press</button><h1 id="title" tabindex="-1">Title</h1></main>';
    one('first').focus();
    one('first').remove();
    await wait();
    expect(focused()).toBe(one('title'));
  });

  it('goes to the heading when the place is unknown', async () => {
    start(PAGE);
    one('pressed').focus();
    // The whole page is replaced, as after signing in.
    document.querySelector('main')!.innerHTML = '<h1 id="title" tabindex="-1">New</h1>';
    await wait();
    expect(focused()).toBe(one('title'));
  });

  it('does nothing without a main part or a heading', async () => {
    start('<button id="pressed">Press</button>');
    one('pressed').focus();
    one('pressed').remove();
    await wait();
    expect(focused()).toBe(document.body);
    document.body.innerHTML = '<main><button id="pressed">Press</button></main>';
    one('pressed').focus();
    one('pressed').remove();
    await wait();
    expect(focused()).toBe(document.body);
  });

  it('leaves the focus where the owner or the screen has put it', async () => {
    start(PAGE);
    one('pressed').focus();
    one('box').remove();
    await wait(20);
    one('other').focus();
    await wait();
    expect(focused()).toBe(one('other'));
  });

  it('does nothing when she had left the button before it was removed', async () => {
    start(PAGE);
    one('pressed').focus();
    one('pressed').blur();
    await wait(20);
    one('box').remove();
    await wait();
    expect(focused()).toBe(document.body);
  });

  it('still knows the button after she went to another window', async () => {
    start(PAGE);
    one('pressed').focus();
    // The button stays the active element then.
    one('pressed').dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    await wait(20);
    one('box').remove();
    await wait();
    expect(focused()).toBe(one('text'));
  });

  it('stops when it closes', async () => {
    const { unmount } = start(PAGE);
    one('pressed').focus();
    one('box').remove();
    await wait(20);
    unmount();
    await wait();
    expect(focused()).toBe(document.body);
  });
});

describe('EC-037 AC-7: in the app', () => {
  const open = async (hash: string, services: ReturnType<typeof fakeServices>) => {
    window.history.replaceState(null, '', `/${hash}`);
    await services.access.signIn(OWNER);
    render(<App connect={() => Promise.resolve(services)} />);
  };
  const pressWithKeyboard = async (name: string) => {
    (await screen.findByRole('button', { name })).focus();
    await userEvent.keyboard('{Enter}');
  };
  const setUp = () => fakeServices(new FakeAccess([OWNER]));

  it('keeps a focus after "Try again" fails, and after it works', async () => {
    const services = setUp();
    services.business.offline = true;
    await open('#/', services);
    await pressWithKeyboard('Try again');
    await wait();
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(focused()).toBe(screen.getByRole('heading', { level: 1 }));
    services.business.offline = false;
    await pressWithKeyboard('Try again');
    await wait();
    expect(screen.getByRole('list', { name: 'Next steps' })).toBeTruthy();
    expect(focused()).toBe(screen.getByRole('heading', { level: 1 }));
  });

  it('stays in the section of Settings that is tried again', async () => {
    const services = setUp();
    services.dailyLimit.offline = true;
    await open('#/settings', services);
    await screen.findByRole('alert');
    services.dailyLimit.offline = false;
    await pressWithKeyboard('Try again');
    await wait();
    expect(focused()).toBe(screen.getByRole('heading', { name: 'Daily limit' }));
  });

  it('goes to the groups of a draft after the deleted ones were removed', async () => {
    const services = setUp();
    const id = 'a'.repeat(32);
    await services.groups.add({ id: 'b'.repeat(32), name: 'Loyal customers' });
    const audience = { ...EMPTY_DRAFT.audience, everyone: true, excludedGroupIds: ['gone'] };
    await createDraft(services, { id, createdBy: OWNER }, { ...EMPTY_DRAFT, audience });
    await open(`#/campaigns/${id}`, services);
    await pressWithKeyboard('Remove deleted groups');
    await wait();
    expect(screen.queryByText(/was deleted/)).toBeNull();
    expect(focused()).toBe(screen.getByRole('group', { name: 'Leave out groups (optional)' }));
  });

  it('goes to the row before a deleted template, and then to what is before the list', async () => {
    const services = setUp();
    for (const name of ['Autumn', 'Spring']) {
      const template = { ...EMPTY_TEMPLATE, id: name, name, updatedAt: new Date(0) };
      await services.templates.add(template, []);
    }
    await open('#/templates', services);
    await pressWithKeyboard('Delete Spring');
    await pressWithKeyboard('Delete');
    await wait();
    expect(focused()).toBe(screen.getByRole('listitem'));
    expect(focused()!.textContent).toContain('Autumn');
    await pressWithKeyboard('Delete Autumn');
    await pressWithKeyboard('Delete');
    await wait();
    expect(focused()!.textContent).toBe('Start from an example');
  });

  it('goes to the list after its first draft was deleted', async () => {
    const services = setUp();
    for (const name of ['May', 'June']) {
      await createDraft(services, { id: name, createdBy: OWNER }, { ...EMPTY_DRAFT, name });
      services.clock.advanceMinutes(1);
    }
    await open('#/campaigns', services);
    await pressWithKeyboard('Delete June');
    await pressWithKeyboard('Delete');
    await wait();
    expect(focused()).toBe(screen.getByRole('list', { name: 'Campaigns' }));
  });

  describe('on the page of a campaign', () => {
    const ID = 'a'.repeat(32);
    const openCampaign = async (services = setUp(), pictureCount = 0) => {
      const { campaigns, clock } = services;
      await createDraft(services, { id: ID, createdBy: OWNER }, EMPTY_DRAFT);
      await campaigns.startAttempt(ID, 'a', () => true);
      await campaigns.finishAttempt(ID, 'a', {
        template: { ...EMPTY_TEMPLATE, updatedAt: clock.now() },
        details: { name: 'Example Shop', address: '', email: '', phone: '' },
        counts: newCounts(10),
        pictureCount,
        confirmedBy: OWNER,
      });
      await open(`#/campaigns/${ID}`, services);
      return services;
    };
    const controls = () => screen.getByRole('region', { name: 'Pause or cancel' });

    it('leaves the focus where "Pause", "Resume" and "Cancel" put it', async () => {
      await openCampaign();
      for (const name of ['Pause', 'Resume', 'Pause']) {
        await pressWithKeyboard(name);
        await wait();
        expect(screen.queryByRole('button', { name })).toBeNull();
        expect(focused()).toBe(controls());
      }
      await pressWithKeyboard('Cancel');
      await pressWithKeyboard('Cancel campaign');
      await wait();
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(focused()).toBe(controls());
    });

    it('stays at the sent email when its pictures are read again', async () => {
      const services = setUp();
      const read = vi.spyOn(services.campaigns, 'getPictures');
      read.mockRejectedValueOnce(fakeError('unavailable'));
      await openCampaign(services, 1);
      await pressWithKeyboard('Try again');
      await wait();
      expect(read).toHaveBeenCalledTimes(2);
      expect(screen.getByRole('group', { name: 'Show the email as on a' })).toBeTruthy();
      expect(focused()).toBe(screen.getByRole('heading', { name: 'Email' }));
    });

    it('stays near when another device cancels while the question is open', async () => {
      const { campaigns } = await openCampaign();
      await pressWithKeyboard('Cancel');
      (await screen.findByRole('button', { name: 'Keep campaign' })).focus();
      await act(async () => void (await controlCampaign(campaigns, ID, 'cancel')));
      await wait();
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(focused()).not.toBe(document.body);
      expect(controls().contains(focused())).toBe(true);
    });

    it('goes on when the campaign finishes and the buttons are gone', async () => {
      const { campaigns } = await openCampaign();
      await pressWithKeyboard('Pause');
      await wait();
      campaigns.endSending(ID, { ...newCounts(10), sent: 10 });
      act(() => campaigns.watching.tell());
      await wait();
      expect(screen.queryByRole('region', { name: 'Pause or cancel' })).toBeNull();
      expect(screen.getByText('All emails were sent.')).toBeTruthy();
      expect(focused()).toBe(screen.getByRole('heading', { name: 'Untitled campaign' }));
    });
  });
});
