// @vitest-environment jsdom
import { act, cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fakeError } from '../adapters/fakes/fake-error.ts';
import { ConfirmDialog } from './ConfirmDialog.tsx';

const onClose = vi.fn();
const action = vi.fn<() => Promise<void>>();

beforeEach(() => {
  onClose.mockReset();
  action.mockReset();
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

const open = () =>
  render(
    <ConfirmDialog title="Delete Ana?" confirmLabel="Delete" action={action} onClose={onClose}>
      This cannot be undone.
    </ConfirmDialog>,
  );
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const pressEscape = () => {
  const dialog = screen.getByRole('dialog');
  const event = createEvent('cancel', dialog, { cancelable: true });
  fireEvent(dialog, event);
  return event.defaultPrevented ? 'stays open' : 'closes';
};

it('opens with its title, and does nothing when cancelled', async () => {
  open();
  const dialog = screen.getByRole<HTMLDialogElement>('dialog', { name: 'Delete Ana?' });
  expect(dialog.open).toBe(true);
  expect(screen.getByText('This cannot be undone.')).toBeTruthy();
  expect(screen.getAllByRole('button').map(({ textContent }) => textContent)).toEqual([
    'Cancel',
    'Delete',
  ]);
  expect(pressEscape()).toBe('closes');

  await userEvent.click(button('Cancel'));
  expect(onClose).toHaveBeenCalledOnce();
  expect(action).not.toHaveBeenCalled();
});

it('acts once when pressed twice, stays open meanwhile and then closes', async () => {
  const deleting = Promise.withResolvers<void>();
  action.mockReturnValue(deleting.promise);
  open();
  await userEvent.dblClick(button('Delete'));
  expect(action).toHaveBeenCalledOnce();
  expect(button('Cancel').disabled).toBe(true);
  expect(button('Delete').getAttribute('aria-disabled')).toBe('true');
  expect(pressEscape()).toBe('stays open');
  expect(onClose).not.toHaveBeenCalled();

  await act(async () => {
    deleting.resolve();
    await deleting.promise;
  });
  expect(onClose).toHaveBeenCalledOnce();
});

it('comes back when the browser closes it during the action, and explains the failure', async () => {
  const deleting = Promise.withResolvers<void>();
  action.mockReturnValue(deleting.promise);
  open();
  const dialog = screen.getByRole<HTMLDialogElement>('dialog');
  await userEvent.click(button('Delete'));
  // Chromium does this at a repeated Escape, without a "cancel" event that could be stopped.
  act(() => dialog.close());
  act(() => dialog.close());
  expect(dialog.open).toBe(true);
  expect(onClose).not.toHaveBeenCalled();

  await act(async () => {
    deleting.reject(fakeError('unavailable'));
    await deleting.promise.catch(() => {});
  });
  expect(screen.getByRole('alert').textContent).toBe(
    'The Email Console could not be reached. Check your internet connection and try again.',
  );
  expect(pressEscape()).toBe('closes');
  act(() => dialog.close());
  expect(onClose).toHaveBeenCalledOnce();
});

it('stays open and explains a failure', async () => {
  action.mockRejectedValue(fakeError('resource-exhausted'));
  open();
  expect(screen.queryByRole('alert')).toBeNull();
  await userEvent.click(button('Delete'));
  expect(screen.getByRole('alert').textContent).toBe(
    "Today's free limit is used up. Please try again tomorrow. Nothing was charged.",
  );
  expect(onClose).not.toHaveBeenCalled();
  expect(button('Cancel').disabled).toBe(false);
});
