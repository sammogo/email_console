import { expect, it, vi } from 'vitest';
import { systemClock } from './system-clock.ts';

it('tells the current time', () => {
  vi.useFakeTimers({ now: Date.parse('2026-01-05T09:00:00.000Z') });
  const now = systemClock.now();
  vi.useRealTimers();
  expect(now.toISOString()).toBe('2026-01-05T09:00:00.000Z');
});
