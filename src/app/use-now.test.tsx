// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FakeClock } from '../adapters/fakes/fake-clock.ts';
import { useNow } from './use-now.ts';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

const start = () => {
  const clock = new FakeClock();
  const { result, unmount } = renderHook(() => useNow(clock));
  const wait = (seconds: number) =>
    act(() => {
      clock.advanceMinutes(seconds / 60);
      vi.advanceTimersByTime(seconds * 1000);
    });
  const show = () =>
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
  const isRight = () => result.current.now.getTime() === clock.now().getTime();
  return { clock, result, unmount, wait, show, isRight };
};

it('EC-031: follows the clock every 30 seconds, and stops with the screen', () => {
  const { result, unmount, wait, isRight } = start();
  expect([isRight(), result.current.isWakingUp]).toEqual([true, false]);
  wait(29);
  expect(isRight()).toBe(false);
  wait(1);
  expect([isRight(), result.current.isWakingUp]).toEqual([true, false]);
  unmount();
  expect(vi.getTimerCount()).toBe(0);
});

it('EC-031: notices that the device slept, until 20 seconds later', () => {
  const { clock, result, wait, show, isRight } = start();
  clock.advanceMinutes(5);
  show();
  expect([isRight(), result.current.isWakingUp]).toEqual([true, false]);
  clock.advanceMinutes(5.1);
  show();
  expect([isRight(), result.current.isWakingUp]).toEqual([true, true]);
  clock.advanceMinutes(19 / 60);
  show();
  expect(result.current.isWakingUp).toBe(true);
  wait(30);
  expect(result.current.isWakingUp).toBe(false);
});
