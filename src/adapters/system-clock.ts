import type { Clock } from '../shared/clock.ts';

/** The clock of this device. */
export const systemClock: Clock = { now: () => new Date() };
