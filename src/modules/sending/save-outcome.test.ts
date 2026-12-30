import { describe, expect, it } from 'vitest';
import { FakeClock } from '../../adapters/fakes/fake-clock.ts';
import { FakeJobDatabase, type WatchSteps } from '../../adapters/fakes/fake-job-database.ts';
import { newCounts } from '../campaigns/counts.ts';
import type { CountedCampaign } from './job-campaign.ts';
import { JobError } from './job-problem.ts';
import { SAVE_TRIES, saveOutcome, type Outcome } from './save-outcome.ts';

const ONE = 'campaigns/one';
const ANA = 'campaigns/one/recipients/ana';

const setUp = (total = 3) => {
  const clock = new FakeClock();
  const store = new FakeJobDatabase(clock);
  store.put(ONE, { name: 'Spring', status: 'running', counts: newCounts(total) });
  store.put(ANA, { status: 'sending', attempts: 1 });
  const [one, ana] = store.read([ONE, ANA]);
  const campaign: CountedCampaign = {
    ...{ path: ONE, updateTime: one!.updateTime },
    ...{ status: 'running', counts: newCounts(total) },
  };
  let saves = 0;
  /** `watch` can change something or fail around each save, and gets the number of the save. */
  const save = (
    outcome: Outcome,
    watch: (save: number, moment: 'before' | 'after') => void = () => {},
  ) => {
    const steps: WatchSteps = ({ kind }, moment) => {
      if (kind !== 'save') return;
      if (moment === 'before') saves += 1;
      watch(saves, moment);
    };
    return saveOutcome({ database: store.connect(steps), clock }, campaign, ana!, outcome);
  };
  return { store, clock, campaign, save, saves: () => saves };
};
const counted = (change: object, total = 3) => ({ ...newCounts(total), ...change });
/** Another run saves one of its own results. */
const countElsewhere = (store: FakeJobDatabase) => {
  const { counts, ...others } = store.data(ONE) as { counts: ReturnType<typeof newCounts> };
  store.put(ONE, { ...others, counts: { ...counts, sent: counts.sent + 1 } });
};

describe('EC-027: saving a result', () => {
  it.each<Exclude<Outcome, { status: 'waiting' }>>([
    { status: 'sent' },
    { status: 'failed', reason: 'refused-by-gmail' },
    { status: 'uncertain', reason: 'run-stopped' },
    { status: 'skipped', reason: 'bounced' },
  ])('AC-7: saves "$status" with its reason (EC-028) and the counts in one step', (outcome) => {
    const { status } = outcome;
    const { store, campaign, save } = setUp();
    save(outcome);
    expect(store.writes).toBe(2);
    expect(store.data(ANA)).toEqual({ ...outcome, attempts: 1 });
    expect(store.data(ONE)).toEqual({
      name: 'Spring',
      status: 'running',
      counts: counted({ [status]: 1 }),
    });
    // The next result can be saved without reading again.
    expect(campaign).toEqual({
      path: ONE,
      updateTime: store.read([ONE])[0]!.updateTime,
      status: 'running',
      counts: counted({ [status]: 1 }),
    });
  });

  it('AC-1: finishes the campaign together with the last result', () => {
    const { store, save } = setUp(1);
    save({ status: 'sent' });
    expect(store.data(ONE)).toMatchObject({ status: 'finished', counts: counted({ sent: 1 }, 1) });
  });

  it('EC-033 AC-1: saves when it finished in that same step, and never again', () => {
    const { store, clock, campaign, save } = setUp(1);
    clock.advanceMinutes(5);
    const finishedAt = clock.now();
    save({ status: 'sent' }, (number, moment) => {
      // The answer is lost, and the next try comes later.
      if (number === 1 && moment === 'after') {
        clock.advanceMinutes(1);
        throw new JobError('maybe-saved');
      }
    });
    const finished = {
      ...{ name: 'Spring', status: 'finished', finishedAt },
      counts: counted({ sent: 1 }, 1),
    };
    expect(store.data(ONE)).toEqual(finished);
    // Another copy of the job can still hold her record as it was before.
    const [ana] = store.read([ANA]);
    const late = { ...ana!, updateTime: 'before' };
    saveOutcome({ database: store, clock }, campaign, late, { status: 'sent' });
    expect(store.data(ONE)).toEqual(finished);
  });

  it('EC-033 AC-1: saves the time of the try that succeeded', () => {
    const { store, clock, save } = setUp(1);
    save({ status: 'sent' }, (number, moment) => {
      if (number > 1 || moment === 'after') return;
      clock.advanceMinutes(1);
      throw new JobError('no-answer');
    });
    expect(store.data(ONE)!['finishedAt']).toEqual(new Date('2026-01-05T09:01:00.000Z'));
  });

  it.each([
    // The last email left while she pressed "Pause".
    ['paused', 1, 'finished'],
    ['paused', 2, 'paused'],
    ['cancelled', 1, 'cancelled'],
    ['cancelled', 2, 'cancelled'],
  ])('EC-032: a campaign that is %s meanwhile, with %i left, is then %s', (status, total, then) => {
    const { store, clock, campaign, save, saves } = setUp(total);
    save({ status: 'sent' }, (number, moment) => {
      if (number === 1 && moment === 'before') store.put(ONE, { ...store.data(ONE), status });
    });
    expect(saves()).toBe(2);
    expect(store.data(ONE)).toEqual({
      ...{ name: 'Spring', status: then },
      // EC-033: only a finished campaign has a finish date.
      ...(then === 'finished' && { finishedAt: clock.now() }),
      counts: counted({ sent: 1 }, total),
    });
    // The run then knows that it must stop.
    expect(campaign.status).toBe(status);
  });

  it('changes only the recipient when she gets another turn', () => {
    const { store, campaign, save } = setUp(1);
    const { updateTime } = campaign;
    save({ status: 'waiting', attempts: 0 });
    expect(store.data(ANA)).toEqual({ status: 'waiting', attempts: 0 });
    expect(store.writes).toBe(1);
    expect(campaign).toEqual({
      ...{ path: ONE, updateTime, status: 'running' },
      counts: newCounts(1),
    });
    expect(store.data(ONE)).toMatchObject({ status: 'running', counts: newCounts(1) });
  });

  it('AC-7: counts correctly when another run changes the counts again and again', () => {
    const { store, campaign, save, saves } = setUp(20);
    save({ status: 'failed', reason: 'tried-3-times' }, (_save, moment) => {
      if (moment === 'before' && saves() < SAVE_TRIES) countElsewhere(store);
    });
    expect(saves()).toBe(10);
    expect(store.data(ANA)!.status).toBe('failed');
    expect(store.data(ONE)!.counts).toEqual(counted({ sent: 9, failed: 1 }, 20));
    expect(campaign.counts).toEqual(counted({ sent: 9, failed: 1 }, 20));
  });

  it('AC-7: finishes the campaign when the other run saved its last result first', () => {
    const { store, save } = setUp(2);
    save({ status: 'sent' }, (number, moment) => {
      if (number === 1 && moment === 'before') countElsewhere(store);
    });
    expect(store.data(ONE)).toMatchObject({ status: 'finished', counts: counted({ sent: 2 }, 2) });
  });

  it('gives up after 10 tries, and leaves everything as it is', () => {
    const { store, save, saves } = setUp(50);
    expect(() =>
      save({ status: 'sent' }, (_save, moment) => {
        if (moment === 'before') countElsewhere(store);
      }),
    ).toThrow(expect.objectContaining({ problem: 'result-not-saved' }));
    expect(saves()).toBe(10);
    expect(store.data(ANA)).toEqual({ status: 'sending', attempts: 1 });
    expect(store.data(ONE)!.counts).toEqual(counted({ sent: 10 }, 50));
  });

  it.each(['before', 'after'] as const)(
    'AC-7: counts once when the answer is lost (%s saving)',
    (when) => {
      const { store, campaign, save, saves } = setUp();
      save({ status: 'sent' }, (number, moment) => {
        if (number === 1 && moment === when) throw new JobError('maybe-saved');
      });
      expect(saves()).toBe(when === 'after' ? 1 : 2);
      expect(store.data(ANA)!.status).toBe('sent');
      expect(store.data(ONE)!.counts).toEqual(counted({ sent: 1 }));
      expect(campaign.counts).toEqual(counted({ sent: 1 }));
      expect(campaign.updateTime).toBe(store.read([ONE])[0]!.updateTime);
    },
  );

  it('reports the last problem when nothing helps', () => {
    const { store, save, saves } = setUp();
    expect(() =>
      save({ status: 'sent' }, () => {
        throw new JobError('free-limit');
      }),
    ).toThrow(expect.objectContaining({ problem: 'free-limit' }));
    expect(saves()).toBe(10);
    expect(store.writes).toBe(0);
  });

  it('changes nothing when another run decided about her meanwhile', () => {
    const { store, campaign, save } = setUp();
    save({ status: 'sent' }, (number, moment) => {
      if (number > 1 || moment === 'after') return;
      store.put(ANA, { status: 'uncertain', attempts: 1 });
      store.put(ONE, { ...store.data(ONE), counts: counted({ uncertain: 1 }) });
    });
    expect(store.data(ANA)!.status).toBe('uncertain');
    expect(store.data(ONE)!.counts).toEqual(counted({ uncertain: 1 }));
    // It goes on with the current counts.
    expect(campaign.counts).toEqual(counted({ uncertain: 1 }));
  });

  it('EC-045: says true only when this call certainly saved it', () => {
    expect(setUp().save({ status: 'sent' })).toBe(true);
    const lost = setUp();
    const isSaved = lost.save({ status: 'sent' }, (number, moment) => {
      if (number === 1 && moment === 'after') throw new JobError('maybe-saved');
    });
    expect(isSaved).toBe(false);
  });

  it.each([
    ['running', true],
    ['paused', false],
    ['cancelled', false],
  ])(
    'EC-045 AC-5: for a running campaign only, when it is %s by now, saves: %s',
    (status, isSaved) => {
      const { store, clock, campaign } = setUp();
      const services = { database: store, clock };
      const [ana] = store.read([ANA]);
      // The run has not noticed it, so the first try is refused.
      store.put(ONE, { ...store.data(ONE), status });
      const failed = { status: 'failed', reason: 'cannot-be-built' } as const;
      expect(saveOutcome(services, campaign, ana!, failed, ['running'])).toBe(isSaved);
      expect(store.data(ANA)!.status).toBe(isSaved ? 'failed' : 'sending');
      expect(store.data(ONE)).toMatchObject({ status, counts: counted({ failed: +isSaved }) });
      expect(campaign.status).toBe(status);
      // Now it knows the status, and does not even try.
      const writes = store.writes;
      const [again] = store.read([ANA]);
      if (!isSaved) saveOutcome(services, campaign, again!, failed, ['running']);
      expect(store.writes).toBe(writes);
    },
  );

  it('saves nothing for a recipient who does not exist', () => {
    const { store, clock, campaign } = setUp();
    const gone = { path: 'campaigns/one/recipients/bea', updateTime: 'before' };
    saveOutcome({ database: store, clock }, campaign, gone, { status: 'sent' });
    expect(store.writes).toBe(0);
  });

  it.each([
    ['is gone', 'campaigns/two', undefined],
    ['has damaged counts', ONE, { counts: { total: 3 } }],
  ])('fails when the campaign %s', (_name, path, data) => {
    const { store, clock } = setUp();
    if (data) store.put(ONE, data);
    const campaign = { path, updateTime: 'before', status: 'running', counts: newCounts(3) };
    const [ana] = store.read([ANA]);
    expect(() =>
      saveOutcome({ database: store, clock }, campaign, ana!, { status: 'sent' }),
    ).toThrow(expect.objectContaining({ problem: 'damaged-campaign' }));
    expect(store.data(ANA)!.status).toBe('sending');
  });
});
