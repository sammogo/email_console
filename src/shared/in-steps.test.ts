import { expect, it } from 'vitest';
import { inSteps } from './in-steps.ts';

it.each([
  [[], []],
  [[1], [[1]]],
  [[1, 2], [[1, 2]]],
  [
    [1, 2, 3, 4, 5],
    [[1, 2], [3, 4], [5]],
  ],
])('splits %j into parts of at most 2', (all, steps) => {
  expect(inSteps<number>(all, 2)).toEqual(steps);
});
