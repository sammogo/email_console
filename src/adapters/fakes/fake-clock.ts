import type { Clock } from '../../shared/clock.ts';

/** A clock that only moves when a test tells it to. */
export class FakeClock implements Clock {
  #time: number;

  constructor(start = '2026-01-05T09:00:00.000Z') {
    this.#time = Date.parse(start);
  }

  now(): Date {
    return new Date(this.#time);
  }

  advanceMinutes(minutes: number): void {
    this.#time += minutes * 60_000;
  }
}
