// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeLinkRequests } from '../adapters/fakes/fake-link-requests.ts';
import { UnsubscribePage } from './UnsubscribePage.tsx';

const ANA = 'ab'.repeat(16);
const MIA = 'cd'.repeat(16);
const UNKNOWN = 'ef'.repeat(16);
const WRONG_LINK = 'This link does not work. To unsubscribe, reply to the email instead.';
const FAILED =
  'That did not work. Check your internet connection and try again. If it still does not work, reply to the email instead.';
const READY = 'Press the button to stop all announcements by email.';
const DONE = 'You are unsubscribed. You will get no more announcements.';
const ALREADY = 'You are already unsubscribed. You do not need to do anything.';

let requests: FakeLinkRequests;
beforeEach(() => {
  requests = new FakeLinkRequests([ANA, MIA]);
});
afterEach(cleanup);

/** Waits until the page has answered. */
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve)));
const open = async (link: string) => {
  window.history.replaceState(null, '', `/unsubscribe${link}`);
  render(<UnsubscribePage requests={requests} />);
  await settle();
};
const changeLink = async (link: string) => {
  window.history.replaceState(null, '', `/unsubscribe${link}`);
  window.dispatchEvent(new HashChangeEvent('hashchange'));
  await settle();
};
const message = () => screen.getByRole('status').textContent;
const button = (name = 'Unsubscribe') => screen.getByRole('button', { name });
const press = async (name?: string) => {
  await userEvent.click(button(name));
  await settle();
};
const noButton = () => expect(screen.queryByRole('button')).toBeNull();

it('AC-1: opening a link shows the button and saves nothing', async () => {
  await open(`#${ANA}`);
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Unsubscribe');
  expect(message()).toBe(READY);
  expect(button().getAttribute('aria-disabled')).toBe('false');
  const description = document.getElementById(button().getAttribute('aria-describedby')!);
  expect(description?.textContent).toBe('This cannot be undone.');
  expect(requests.tries).toBe(0);
});

it('AC-2: pressing the button saves the request', async () => {
  await open(`#${ANA}`);
  await press();
  expect(message()).toBe(DONE);
  noButton();
  expect([...requests.saved]).toEqual([ANA]);
});

it('AC-2: works with the keyboard', async () => {
  await open(`#${ANA}`);
  await userEvent.tab();
  expect(document.activeElement).toBe(button());
  await userEvent.keyboard('{Enter}');
  await settle();
  expect(message()).toBe(DONE);
});

it('AC-3: opening the link again says that she is already unsubscribed', async () => {
  requests.saved.add(ANA);
  await open(`#${ANA}`);
  expect(message()).toBe(ALREADY);
  noButton();
  expect(requests.tries).toBe(0);
});

it.each(['', '#', '#hello', `#${ANA.slice(1)}`])(
  'AC-6: a link without a code does not work ("%s")',
  async (link) => {
    await open(link);
    expect(message()).toBe(WRONG_LINK);
    noButton();
    expect(requests.tries).toBe(0);
  },
);

it('AC-6: a wrong code does not work after pressing the button', async () => {
  await open(`#${UNKNOWN}`);
  await press();
  expect(message()).toBe(WRONG_LINK);
  noButton();
  expect(requests.saved.size).toBe(0);
});

describe('AC-7: without a connection', () => {
  it('says that it did not work, and trying again works later', async () => {
    requests.offline = true;
    await open(`#${ANA}`);
    expect(message()).toBe(READY);
    await press();
    expect(message()).toBe(FAILED);
    expect(document.body.textContent).not.toMatch(/unsubscribed/i);
    expect(document.activeElement).toBe(button('Try again'));
    expect(requests.saved.size).toBe(0);

    requests.offline = false;
    await press('Try again');
    expect(message()).toBe(DONE);
    expect([...requests.saved]).toEqual([ANA]);
  });

  it('trying again after a lost answer ends at "unsubscribed"', async () => {
    await open(`#${ANA}`);
    requests.loseNextAnswer = true;
    await press();
    expect(message()).toBe(FAILED);
    requests.offline = false;
    await press('Try again');
    expect(message()).toBe(DONE);
  });
});

it('a second press while saving does nothing', async () => {
  await open(`#${ANA}`);
  let answer = (_saved: boolean) => {};
  const save = vi
    .spyOn(requests, 'save')
    .mockReturnValue(new Promise<boolean>((resolve) => (answer = resolve)));
  await press();
  expect(message()).toBe('Please wait…');
  expect(button().getAttribute('aria-disabled')).toBe('true');
  await press();
  expect(save.mock.calls).toEqual([[ANA]]);
  answer(true);
  await settle();
  expect(message()).toBe(DONE);
});

it('pressing the button in a second tab also ends at "unsubscribed"', async () => {
  await open(`#${ANA}`);
  requests.saved.add(ANA);
  await press();
  expect(message()).toBe(DONE);
});

it('the test link unsubscribes nobody', async () => {
  const exists = vi.spyOn(requests, 'exists');
  await open('#test');
  expect(message()).toBe('This is a test link. Nobody was unsubscribed.');
  noButton();
  expect(exists).not.toHaveBeenCalled();
  expect(requests.tries).toBe(0);
});

it('extra characters from an email program do not break a link', async () => {
  await open(`#${ANA}?utm_source=x`);
  await press();
  expect([...requests.saved]).toEqual([ANA]);
});

describe('AC-7: when the database does not answer', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    return () => vi.useRealTimers();
  });

  const wait = (milliseconds: number) => act(() => vi.advanceTimersByTimeAsync(milliseconds));
  /** Replaces the next answers of a function. Each one waits until the test gives it. */
  const hold = (name: 'exists' | 'save') => {
    const answers: ((value: boolean) => void)[] = [];
    const lose: (() => void)[] = [];
    vi.spyOn(requests, name).mockImplementation(
      () =>
        new Promise<boolean>((resolve, reject) => {
          answers.push(resolve);
          lose.push(() => reject(new Error('No connection.')));
        }),
    );
    const give = (index: number, value: boolean) => {
      answers[index]!(value);
      return wait(0);
    };
    const fail = (index: number) => {
      lose[index]!();
      return wait(0);
    };
    return { answers, give, fail };
  };
  const start = () => {
    window.history.replaceState(null, '', `/unsubscribe#${ANA}`);
    render(<UnsubscribePage requests={requests} />);
    return wait(0);
  };
  const pressNow = (name?: string) => {
    fireEvent.click(button(name));
    return wait(0);
  };

  it('shows the button after 4 seconds', async () => {
    hold('exists');
    await start();
    await wait(3_999);
    expect(message()).toBe('Loading…');
    noButton();
    await wait(1);
    expect(message()).toBe(READY);
    expect(button()).toBeTruthy();
    expect(requests.tries).toBe(0);
  });

  it('a late "already" replaces the button', async () => {
    const opening = hold('exists');
    await start();
    await wait(4_000);
    await opening.give(0, true);
    expect(message()).toBe(ALREADY);
    noButton();
  });

  it('a quick "already" stays after 4 seconds', async () => {
    requests.saved.add(ANA);
    await start();
    expect(vi.getTimerCount()).toBe(0);
    await wait(4_000);
    expect(message()).toBe(ALREADY);
  });

  it.each([true, false])(
    'a late answer (%s) replaces neither a running press nor its result',
    async (late) => {
      const opening = hold('exists');
      const saving = hold('save');
      await start();
      await wait(4_000);
      await pressNow();
      await opening.give(0, late);
      expect(message()).toBe('Please wait…');
      await saving.give(0, true);
      expect(message()).toBe(DONE);
    },
  );

  it.each([true, false])('a late answer (%s) does not replace a failed press', async (late) => {
    const opening = hold('exists');
    hold('save');
    await start();
    await wait(4_000);
    await pressNow();
    await wait(15_000);
    await opening.give(0, late);
    expect(message()).toBe(FAILED);
  });

  it('a press gives up after 15 seconds, and a late success still counts', async () => {
    const saving = hold('save');
    await start();
    await pressNow();
    await wait(14_999);
    expect(message()).toBe('Please wait…');
    await wait(1);
    expect(message()).toBe(FAILED);
    expect(button('Try again').getAttribute('aria-disabled')).toBe('false');
    await saving.give(0, true);
    expect(message()).toBe(DONE);
    noButton();
  });

  it('the late failure of an earlier press does not stop a newer one', async () => {
    const saving = hold('save');
    await start();
    await pressNow();
    await wait(15_000);
    await pressNow('Try again');
    await saving.fail(0);
    expect(message()).toBe('Please wait…');
    expect(saving.answers).toHaveLength(2);
    await wait(14_999);
    expect(message()).toBe('Please wait…');
    await wait(1);
    expect(message()).toBe(FAILED);
  });

  it('a late success stays when a newer press fails', async () => {
    const saving = hold('save');
    await start();
    await pressNow();
    await wait(15_000);
    await pressNow('Try again');
    await saving.give(0, true);
    expect(message()).toBe(DONE);
    await wait(15_000);
    expect(message()).toBe(DONE);
  });

  it('no timer is left after an answer or after closing the page', async () => {
    await start();
    await pressNow();
    expect(message()).toBe(DONE);
    expect(vi.getTimerCount()).toBe(0);
    cleanup();
    hold('exists');
    await start();
    expect(vi.getTimerCount()).toBe(1);
    cleanup();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('when the address changes while the page is open', () => {
  it('starts again for the other link', async () => {
    await open(`#${ANA}`);
    await press();
    await changeLink(`#${MIA}`);
    expect(message()).toBe(READY);
    expect([...requests.saved]).toEqual([ANA]);
    await press();
    expect([...requests.saved]).toEqual([ANA, MIA]);
    await changeLink('');
    expect(message()).toBe(WRONG_LINK);
  });

  it('does not show a late answer for the other link', async () => {
    let answer = (_exists: boolean) => {};
    vi.spyOn(requests, 'exists').mockReturnValueOnce(
      new Promise<boolean>((resolve) => (answer = resolve)),
    );
    await open(`#${ANA}`);
    expect(message()).toBe('Loading…');
    noButton();
    await changeLink(`#${MIA}`);
    answer(true);
    await settle();
    expect(message()).toBe(READY);
  });

  it('stops listening when the page closes', async () => {
    const remove = vi.spyOn(window, 'removeEventListener');
    await open(`#${ANA}`);
    cleanup();
    expect(remove).toHaveBeenCalledWith('hashchange', expect.any(Function));
  });
});
