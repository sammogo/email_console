/** Tells the time. Logic receives a clock, so tests can skip days. */
export interface Clock {
  now(): Date;
}
