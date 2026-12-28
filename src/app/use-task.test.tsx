// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { expect, it } from 'vitest';
import { useTask } from './use-task.ts';

it('ignores the late result of an older task', async () => {
  const first = Promise.withResolvers<string>();
  const second = Promise.withResolvers<string>();
  const { result, rerender } = renderHook(({ task }) => useTask(task), {
    initialProps: { task: () => first.promise },
  });
  expect(result.current.outcome).toEqual({ status: 'loading' });

  rerender({ task: () => second.promise });
  await act(async () => {
    second.resolve('new');
    await second.promise;
  });
  await act(async () => {
    first.resolve('old');
    await first.promise;
  });
  expect(result.current.outcome).toEqual({ status: 'done', value: 'new' });
});

it('ignores the late failure of an older task', async () => {
  const first = Promise.withResolvers<string>();
  const { result, rerender } = renderHook(({ task }) => useTask(task), {
    initialProps: { task: () => first.promise },
  });
  rerender({ task: () => Promise.resolve('new') });
  await act(async () => {
    first.reject(new Error('Too late.'));
    await first.promise.catch(() => {});
  });
  expect(result.current.outcome).toEqual({ status: 'done', value: 'new' });
});
