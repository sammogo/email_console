import { describe, expect, it } from 'vitest';
import { FakeClock } from '../../src/adapters/fakes/fake-clock.ts';
import { FakeGmail } from '../../src/adapters/fakes/fake-gmail.ts';
import { DailyLimitError } from '../../src/modules/sending/email-sender.ts';
import { loadWorker, runOnTimer } from './worker-simulator.ts';

describe('loadWorker', () => {
  it('runs the top-level function with the given globals', () => {
    const worker = loadWorker('function runQueue() { return add(1, 2); }', {
      add: (a: number, b: number) => a + b,
    });
    expect(worker.runQueue()).toBe(3);
  });

  it('offers no internet or Node features', () => {
    const code = `function runQueue() {
      return [typeof fetch, typeof require, typeof process, typeof setTimeout, typeof window];
    }`;
    expect(loadWorker(code).runQueue()).toEqual(Array(5).fill('undefined'));
  });

  it('rejects a file without runQueue', () => {
    expect(() => loadWorker('var x = 1;')).toThrow('must declare a top-level function');
  });
});

describe('runOnTimer', () => {
  it('simulates a send that lasts several days', () => {
    const clock = new FakeClock();
    const gmail = new FakeGmail(clock, 100);
    let waiting = 250;
    const job = () => {
      try {
        for (let count = 0; count < 5 && waiting > 0; count++) {
          gmail.send({ to: `c${waiting}@example.com`, subject: 'Hi', html: 'Hi' });
          waiting--;
        }
      } catch (error) {
        if (!(error instanceof DailyLimitError)) throw error;
      }
    };
    expect(runOnTimer(job, clock, { everyMinutes: 10, forDays: 3 })).toEqual({
      runs: 432,
      errors: [],
    });
    const perDay = Map.groupBy(gmail.sent, ({ at }) => at.toISOString().slice(0, 10));
    expect(gmail.sent).toHaveLength(250);
    expect([...perDay.values()].map((day) => day.length)).toEqual([100, 100, 50]);
  });

  it('continues after a crash', () => {
    let runs = 0;
    const job = () => {
      if (++runs === 1) throw new Error('crash');
    };
    const result = runOnTimer(job, new FakeClock(), { everyMinutes: 60, forDays: 0.125 });
    expect(result).toEqual({ runs: 3, errors: ['Error: crash'] });
    expect(runs).toBe(3);
  });
});
