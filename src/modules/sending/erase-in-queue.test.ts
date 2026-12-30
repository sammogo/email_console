/** EC-045: customers who are deleted while the job sends, also between any two steps of a run. */
import { describe, expect, it } from 'vitest';
import { FakeClock } from '../../adapters/fakes/fake-clock.ts';
import {
  FakeJobDatabase,
  type DatabaseStep,
  type WatchSteps,
} from '../../adapters/fakes/fake-job-database.ts';
import { newCounts, type CampaignCounts } from '../campaigns/counts.ts';
import { EMPTY_TEMPLATE } from '../templates/templates.ts';
import { TemporarySendError } from './email-sender.ts';
import { JobError } from './job-problem.ts';
import { sendQueue } from './send-queue.ts';

const SHOP = { id: 'shop-id', email: 'shop@example.com' };
const OTHER = { id: 'other-id', email: 'other@example.com' };
const NAMES = ['ana', 'bea', 'cleo'];
const TEMPLATE = {
  ...EMPTY_TEMPLATE,
  ...{ subject: 'Hello {{firstName}}', text: 'We have news.' },
  fallbacks: { firstName: 'there', lastName: '', fullName: 'there' },
};
const DETAILS = { name: 'Shop', address: '1 Main Street', email: 'shop@example.com', phone: '' };
const NOTHING: WatchSteps = () => {};
const DEAD = new Error('The program is gone.');

class World {
  readonly clock = new FakeClock();
  readonly store = new FakeJobDatabase(this.clock);
  readonly sent: string[] = [];
  readonly subjects: string[] = [];
  readonly problems: Record<string, Error[]> = {};

  constructor() {
    this.store.put('settings/sender', { senderId: SHOP.id });
    this.store.put('worker/state', { sentAt: [] });
  }

  add(id = 'one', names = NAMES): this {
    this.store.put(`campaigns/${id}`, {
      ...{ status: 'running', confirmedAt: this.clock.now(), pictureCount: 0 },
      ...{ template: TEMPLATE, details: DETAILS, counts: newCounts(names.length) },
    });
    for (const name of names) {
      const person = { email: `${name}@example.com`, firstName: name, lastName: '' };
      const linkCode = `code${name}`;
      this.store.put(this.pathOf(name, id), {
        ...{ ...person, linkCode, status: 'waiting', attempts: 0 },
      });
      this.store.put(`customers/${name}`, { ...person, linkCode });
      this.store.put(`unsubscribeLinks/${linkCode}`, { customerIds: [name] });
    }
    return this;
  }
  addTest(name: string): this {
    this.store.put('allowedUsers/owner@example.com', {});
    this.store.put('testEmails/one', {
      ...{ to: 'owner@example.com', template: TEMPLATE, details: DETAILS, pictureCount: 0 },
      ...{ customerId: name, firstName: name, lastName: '', requestedAt: this.clock.now() },
      ...{ status: 'waiting', attempts: 0, needsJob: true },
    });
    return this;
  }
  /** What the panel does in one step. */
  delete(name: string): void {
    this.store.remove(`customers/${name}`);
    const requestedAt = this.clock.now();
    this.store.put(`erasures/code${name}`, { customerId: name, requestedAt, done: false });
  }

  pathOf = (name: string, id = 'one') => `campaigns/${id}/recipients/${name}`;
  person = (name: string, id = 'one') => this.store.data(this.pathOf(name, id))!;
  campaign = (id = 'one') =>
    this.store.data(`campaigns/${id}`) as { status: string; counts: CampaignCounts };
  isDone = (name: string) => this.store.data(`erasures/code${name}`)!['done'];
  setStatus = (status: string) => this.store.put('campaigns/one', { ...this.campaign(), status });

  run(watch = NOTHING, onSend: (name: string) => void = () => {}, account = SHOP) {
    return sendQueue({
      database: this.store.connect(watch),
      gmail: {
        emailsLeft: () => 1000,
        send: ({ to, subject }) => {
          const name = to.split('@')[0]!;
          onSend(name);
          const problem = this.problems[name]?.shift();
          if (problem) throw problem;
          this.sent.push(name);
          this.subjects.push(subject);
        },
      },
      clock: this.clock,
      siteAddress: 'https://shop.example.com',
      account,
    });
  }

  /** Runs until nothing changes any more, as the timer does. */
  finish(): void {
    for (let runs = 0; runs < 3; runs++) {
      this.clock.advanceMinutes(11);
      this.run();
    }
  }

  expectConsistent(when: string): void {
    const statuses = this.store.list('campaigns/one/recipients').map((one) => one['status']);
    const count = (status: string) => statuses.filter((one) => one === status).length;
    expect(this.campaign().counts, when).toEqual({
      ...{ total: NAMES.length, sent: count('sent'), failed: count('failed') },
      ...{ uncertain: count('uncertain'), skipped: count('skipped') },
    });
  }
  expectErased(name: string, when = ''): void {
    const nothing = { email: '', firstName: '', lastName: '', isErased: true };
    expect(this.person(name), when).toMatchObject(nothing);
    expect(this.isDone(name), when).toBe(true);
  }
}

const isStart = ({ changes }: DatabaseStep) => changes[0]?.data['status'] === 'sending';
const isLastRead = ({ kind, paths }: DatabaseStep) =>
  kind === 'read' && paths.length === 1 && paths[0] === 'campaigns/one';
const once = (
  fits: (step: DatabaseStep) => boolean,
  when: 'before' | 'after',
  act: () => void,
): WatchSteps => {
  let isDone = false;
  return (step, moment) => {
    if (isDone || moment !== when || !fits(step)) return;
    isDone = true;
    act();
  };
};
const at = (place: number, act: () => void): WatchSteps => {
  let count = 0;
  return () => {
    if (count++ === place) act();
  };
};
/** From this place on, the program is gone. */
const dieAt = (place: number): WatchSteps => {
  let count = 0;
  return () => {
    if (count++ >= place) throw DEAD;
  };
};
const survive = (work: () => unknown): void => {
  try {
    work();
  } catch (error) {
    if (error !== DEAD) throw error;
  }
};
const SKIPPED = { status: 'skipped', reason: 'customer-deleted' };

describe('EC-045: whole runs', () => {
  it('AC-3: sends her nothing, counts her as skipped and finishes the campaign', () => {
    const world = new World().add();
    world.delete('ana');
    expect(world.run()).toEqual({ sent: 2 });
    expect(world.sent).toEqual(['bea', 'cleo']);
    expect(world.person('ana')).toMatchObject(SKIPPED);
    world.expectErased('ana');
    expect(world.campaign()).toMatchObject({
      status: 'finished',
      counts: { ...newCounts(3), sent: 2, skipped: 1 },
    });
  });

  it('AC-3: finishes a campaign in which only deleted customers were waiting', () => {
    const world = new World().add('one', ['ana']);
    world.delete('ana');
    expect(world.run()).toEqual({ sent: 0 });
    expect(world.campaign().status).toBe('finished');
  });

  it('is also done by an account that may not send', () => {
    const world = new World().add();
    world.delete('ana');
    expect(world.run(NOTHING, undefined, OTHER)).toEqual({ sent: 0 });
    world.expectErased('ana');
    expect(world.sent).toEqual([]);
  });

  it('AC-3: knows the reason when she is deleted after the run looked for requests', () => {
    const world = new World().add();
    world.run(NOTHING, (name) => {
      if (name === 'ana') world.delete('bea');
    });
    expect(world.sent).toEqual(['ana', 'cleo']);
    // Her name is gone in the same step.
    expect(world.person('bea')).toMatchObject({ ...SKIPPED, email: '', isErased: true });
    world.run();
    world.expectErased('bea');
    world.expectConsistent('');
  });

  it('erases somebody who waits although her request was already done', () => {
    // A campaign was confirmed with what was read before she was deleted.
    const world = new World().add('one', ['bea']);
    world.delete('ana');
    world.run();
    expect(world.isDone('ana')).toBe(true);
    const erasure = world.store.data('erasures/codeana')!;
    world.add();
    world.store.remove('customers/ana');
    expect(world.store.data('erasures/codeana')).toEqual(erasure);
    world.run();
    expect(world.sent).not.toContain('ana');
    expect(world.person('ana')).toMatchObject(SKIPPED);
    world.expectErased('ana');
  });

  it('AC-6: sends to the new customer with the same address', () => {
    const world = new World().add('old', ['ana']);
    world.run();
    world.delete('ana');
    world.store.put('customers/ana', { linkCode: 'codenew' });
    world.add('one', ['bea']);
    const person = { email: 'ana@example.com', firstName: 'Ana 2', lastName: '' };
    world.store.put(world.pathOf('ana'), {
      ...{ ...person, linkCode: 'codenew', status: 'waiting', attempts: 0 },
    });
    world.store.put('campaigns/one', { ...world.campaign(), counts: newCounts(2) });
    expect(world.run()).toEqual({ sent: 2 });
    expect(world.sent).toEqual(['ana', 'ana', 'bea']);
    expect(world.person('ana')).toMatchObject({ ...person, status: 'sent' });
    expect(world.person('ana', 'old')).toMatchObject({ email: '', status: 'sent' });
  });

  it('AC-4: a run that died makes her uncertain, and the same later run erases her', () => {
    const world = new World().add();
    survive(() =>
      world.run(
        once(isStart, 'after', () => {
          throw DEAD;
        }),
      ),
    );
    world.delete('ana');
    world.setStatus('paused');
    world.run();
    expect(world.person('ana')).toMatchObject({ status: 'sending', firstName: 'ana' });
    world.clock.advanceMinutes(11);
    world.run();
    expect(world.person('ana')).toMatchObject({ status: 'uncertain', reason: 'run-stopped' });
    world.expectErased('ana');
    expect(world.sent).toEqual([]);
  });

  it('keeps on sending when a request is damaged', () => {
    const world = new World().add();
    world.delete('ana');
    world.store.put('unsubscribeLinks/codeana', {});
    expect(() => world.run()).toThrow(expect.objectContaining({ problem: 'damaged-record' }));
    expect(world.sent).toEqual(['bea', 'cleo']);
    expect(world.person('ana')).toMatchObject(SKIPPED);
  });

  it('ends the run when the requests cannot be read', () => {
    const world = new World().add();
    const lose = once(
      ({ paths }) => paths[0] === 'erasures',
      'before',
      () => {
        throw new JobError('no-answer');
      },
    );
    expect(() => world.run(lose)).toThrow(expect.objectContaining({ problem: 'no-answer' }));
    expect(world.sent).toEqual([]);
  });

  it('AC-2: a test names nobody after it was sent, also when it was asked for later', () => {
    const world = new World().add('one', ['ana']);
    world.run();
    world.delete('ana');
    world.run();
    // Her preview was still open.
    world.addTest('ana').run();
    expect(world.subjects.at(-1)).toBe('[Test] Hello ana');
    const nobody = { customerId: '', firstName: '', lastName: '' };
    expect(world.store.data('testEmails/one')).toMatchObject({ status: 'sent', ...nobody });
  });

  it('sends a waiting test without the name of a deleted customer', () => {
    const world = new World().add().addTest('ana');
    world.delete('ana');
    world.run();
    expect(world.subjects[0]).toBe('[Test] Hello there');
  });
});

describe('EC-045 AC-5: a deletion between any two steps', () => {
  const places = (() => {
    let count = 0;
    new World()
      .add()
      .addTest('ana')
      .run(() => {
        count += 1;
      });
    return Array.from({ length: count }, (_, place) => place);
  })();
  /** After "sending" was saved, the email may still leave. Before that, never. */
  const expectDone = (world: World, when: string) => {
    world.finish();
    world.expectErased('ana', when);
    world.expectConsistent(when);
    // After a run that died, somebody who got her email can be "uncertain".
    const { sent, uncertain } = world.campaign().counts;
    const got = new Set(world.sent.filter((name) => name !== 'owner')).size;
    expect(got, when).toBeGreaterThanOrEqual(sent);
    expect(got, when).toBeLessThanOrEqual(sent + uncertain);
    expect(world.campaign().status, when).toBe('finished');
    expect(world.store.data('testEmails/one'), when).toMatchObject({ firstName: '' });
    for (const name of NAMES) {
      const times = world.sent.filter((one) => one === name).length;
      expect(times, `${when}, ${name}`).toBeLessThanOrEqual(1);
    }
  };

  it('sends nobody two emails, and erases her', () => {
    expect(places.length).toBeGreaterThan(30);
    for (const place of places) {
      const world = new World().add().addTest('ana');
      world.run(at(place, () => world.delete('ana')));
      expectDone(world, `place ${place}`);
    }
  });

  it('never sends after another copy applied the request', () => {
    for (const place of places) {
      const world = new World().add().addTest('ana');
      let isApplied = false;
      const erase = () => {
        world.delete('ana');
        world.run(NOTHING, undefined, OTHER);
        isApplied = world.isDone('ana') === true || world.person('ana')['isErased'] === true;
      };
      world.run(at(place, erase), (name) => {
        expect(name === 'ana' && isApplied, `place ${place}`).toBe(false);
      });
      // A sent email is never taken for an uncertain one.
      expect(world.campaign().counts.uncertain, `place ${place}`).toBe(0);
      expectDone(world, `place ${place}`);
    }
  });

  it('works when the first run dies anywhere after another copy did it', () => {
    for (const place of places) {
      const world = new World().add().addTest('ana');
      survive(() => world.run(dieAt(place)));
      world.delete('ana');
      world.run(NOTHING, undefined, OTHER);
      expectDone(world, `place ${place}`);
    }
  });

  it('AC-4: a sent email is counted as sent when she is deleted while Gmail has it', () => {
    const world = new World().add();
    world.run(NOTHING, (name) => {
      if (name !== 'ana') return;
      world.delete('ana');
      world.run(NOTHING, undefined, OTHER);
      expect(world.person('ana')).toMatchObject({ status: 'sending', firstName: 'ana' });
    });
    expect(world.person('ana')).toMatchObject({ status: 'sent' });
    expectDoneWithoutTest(world);
  });

  it('gives no second try to somebody who was deleted during the first one', () => {
    const world = new World().add();
    world.problems['ana'] = [new TemporarySendError()];
    world.run(NOTHING, (name) => {
      if (name === 'ana') world.delete('ana');
    });
    expect(world.sent).not.toContain('ana');
    world.run();
    expect(world.person('ana')).toMatchObject(SKIPPED);
    expectDoneWithoutTest(world);
  });

  it('skips her in a campaign that was paused right before her email', () => {
    const world = new World().add();
    const stop = () => {
      world.delete('ana');
      world.setStatus('paused');
    };
    world.run(once(isLastRead, 'before', stop));
    expect(world.sent).toEqual([]);
    expect(world.person('ana')).toMatchObject({ status: 'waiting', firstName: 'ana' });
    world.run();
    expect(world.person('ana')).toMatchObject(SKIPPED);
    expect(world.campaign().status).toBe('paused');
    world.expectConsistent('');
  });

  it('never counts her as failed when her campaign is cancelled while another one is being sent', () => {
    const world = new World().add('first', ['bea']);
    world.clock.advanceMinutes(1);
    world.add('one', ['ana', 'cleo']);
    // This run read both campaigns before. The other copy erases her while it still sends the first.
    world.run(NOTHING, (name) => {
      if (name !== 'bea') return;
      world.delete('ana');
      world.setStatus('cancelled');
      world.run(NOTHING, undefined, OTHER);
      expect(world.person('ana')).toMatchObject({ status: 'waiting', isErased: true });
    });
    expect(world.sent).toEqual(['bea']);
    expect(world.person('ana')).toMatchObject({ status: 'waiting', email: '', isErased: true });
    expect(world.campaign()).toMatchObject({ status: 'cancelled', counts: newCounts(2) });
  });

  /** Why somebody can get a result before the job has asked whether the campaign is running. */
  const early: [string, (world: World) => void, object][] = [
    [
      'whose email cannot be built',
      (world) => world.store.put(world.pathOf('ana'), { ...world.person('ana'), email: 'ana' }),
      { status: 'failed', reason: 'cannot-be-built' },
    ],
    [
      'who unsubscribed',
      (world) => world.store.put('unsubscribes/codeana', { at: world.clock.now(), applied: false }),
      { status: 'skipped', reason: 'unsubscribed' },
    ],
  ];
  const stops = ['paused', 'cancelled'];
  it.each(early.flatMap((one) => stops.map((status) => [...one, status] as const)))(
    'decides nothing about somebody %s after the campaign was stopped',
    (_name, change, result, status) => {
      const world = new World().add('first', ['bea']);
      world.clock.advanceMinutes(1);
      world.add('one', ['ana', 'cleo']);
      world.run(NOTHING, (name) => {
        if (name !== 'bea') return;
        change(world);
        world.setStatus(status);
      });
      expect(world.sent).toEqual(['bea']);
      expect(world.person('ana')).toMatchObject({ status: 'waiting', firstName: 'ana' });
      expect(world.campaign()).toMatchObject({ status, counts: newCounts(2) });
      if (status === 'cancelled') return;
      // It is decided once when the campaign goes on, so the job does not try for ever.
      world.setStatus('running');
      world.run();
      expect(world.person('ana')).toMatchObject(result);
      expect(world.campaign().status).toBe('finished');
    },
  );

  it('decides nothing after it noticed the stop while it ended an old "sending"', () => {
    const world = new World().add('one', ['ana', 'bea']);
    world.store.put(world.pathOf('ana'), { ...world.person('ana'), email: 'ana' });
    const sendingAt = world.clock.now();
    const old = { ...world.person('bea'), status: 'sending', attempts: 1, sendingAt };
    world.store.put(world.pathOf('bea'), old);
    world.clock.advanceMinutes(11);
    const isEnding = ({ changes }: DatabaseStep) => changes[0]?.data['status'] === 'uncertain';
    world.run(once(isEnding, 'before', () => world.setStatus('cancelled')));
    expect(world.person('bea')).toMatchObject({ status: 'uncertain' });
    expect(world.person('ana')).toMatchObject({ status: 'waiting' });
    const counts = { ...newCounts(2), uncertain: 1 };
    expect(world.campaign()).toMatchObject({ status: 'cancelled', counts });
  });

  it.each<[string, (world: World) => void]>([
    [
      'is on the do-not-send list',
      (world) => world.store.put('suppressions/ana', { bouncedAt: world.clock.now() }),
    ],
    [
      'unsubscribes during the run',
      (world) => world.store.put('unsubscribes/codeana', { at: world.clock.now(), applied: false }),
    ],
  ])('erases her in a campaign that was confirmed very late, when she also %s', (_name, block) => {
    const world = new World().add('first', ['bea']);
    world.delete('ana');
    world.clock.advanceMinutes(6);
    world.run();
    expect(world.isDone('ana')).toBe(true);
    world.add('first', ['bea']);
    world.clock.advanceMinutes(1);
    world.add('one', ['ana']);
    world.store.remove('customers/ana');
    world.run(NOTHING, () => block(world));
    expect(world.person('ana')).toMatchObject(SKIPPED);
    world.expectErased('ana');
    expect(world.sent).not.toContain('ana');
  });

  it('keeps her waiting when nobody can read whether she was deleted', () => {
    const world = new World().add('one', ['ana']);
    const isAsked = ({ paths }: DatabaseStep) => paths[1] === 'erasures/codeana';
    const refuse = once(isAsked, 'before', () => {
      throw new JobError('damaged-record');
    });
    const request = once(
      ({ kind, paths }) => kind === 'find' && paths[0] === 'campaigns/one/recipients',
      'after',
      () => world.store.put('unsubscribes/codeana', { at: world.clock.now(), applied: false }),
    );
    const watch: WatchSteps = (step, moment) => {
      request(step, moment);
      refuse(step, moment);
    };
    expect(() => world.run(watch)).toThrow(expect.objectContaining({ problem: 'damaged-record' }));
    expect(world.sent).toEqual([]);
    expect(world.person('ana')).toMatchObject({ status: 'waiting' });
    world.run();
    expect(world.person('ana')).toMatchObject({ status: 'skipped', reason: 'unsubscribed' });
  });

  const expectDoneWithoutTest = (world: World) => {
    world.finish();
    world.expectErased('ana');
    world.expectConsistent('');
    expect(world.campaign().status).toBe('finished');
  };
});
