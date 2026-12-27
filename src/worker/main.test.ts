import { expect, it } from 'vitest';
import { runQueue } from './main.ts';

it('sends nothing yet', () => {
  expect(runQueue()).toEqual({ sent: 0 });
});
