// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useAction } from './use-action.ts';

it('EC-047: passes on which button was pressed', async () => {
  const save = vi.fn((_button: string) => Promise.resolve());
  const { result } = renderHook(() => useAction(save));
  await act(() => result.current.run('New template'));
  expect(save).toHaveBeenCalledExactlyOnceWith('New template');
});

it('runs once when the button is pressed twice while saving, and can run again later', async () => {
  const saving = Promise.withResolvers<void>();
  const save = vi.fn(() => saving.promise);
  const { result } = renderHook(() => useAction(save));
  expect(result.current.busy).toBe(false);

  act(() => {
    void result.current.run();
    void result.current.run();
  });
  expect(save).toHaveBeenCalledTimes(1);
  expect(result.current.busy).toBe(true);

  await act(async () => {
    saving.resolve();
    await saving.promise;
  });
  expect(result.current.busy).toBe(false);
  await act(() => result.current.run());
  expect(save).toHaveBeenCalledTimes(2);
});

it('keeps a failure until the next try', async () => {
  const failure = new Error('No.');
  const save = vi.fn<() => Promise<void>>().mockRejectedValueOnce(failure).mockResolvedValue();
  const { result } = renderHook(() => useAction(save));
  await act(() => result.current.run());
  expect(result.current.error).toBe(failure);
  expect(result.current.busy).toBe(false);
  await act(() => result.current.run());
  expect(result.current.error).toBeUndefined();
});

it('forgets a failure when asked to', async () => {
  const { result } = renderHook(() => useAction(() => Promise.reject(new Error('No.'))));
  await act(() => result.current.run());
  expect(result.current.error).toBeInstanceOf(Error);
  act(() => result.current.forgetError());
  expect(result.current.error).toBeUndefined();
});
