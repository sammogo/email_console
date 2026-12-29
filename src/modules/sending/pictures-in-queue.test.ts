/** Campaigns with pictures in whole runs of the job. */
import { describe, expect, it } from 'vitest';
import { FakeClock } from '../../adapters/fakes/fake-clock.ts';
import { FakeGmail } from '../../adapters/fakes/fake-gmail.ts';
import {
  FakeJobDatabase,
  type DatabaseStep,
  type WatchSteps,
} from '../../adapters/fakes/fake-job-database.ts';
import { newCounts } from '../campaigns/counts.ts';
import type { TemplatePicture } from '../templates/pictures.ts';
import { EMPTY_TEMPLATE } from '../templates/templates.ts';
import { JobError, type JobProblem } from './job-problem.ts';
import { sendQueue } from './send-queue.ts';

const picture = (content: number, position: TemplatePicture['position']): TemplatePicture => ({
  data: new Uint8Array([255, content]),
  type: 'image/jpeg',
  width: 1000,
  height: 750,
  alt: `Picture ${content}`,
  position,
});
const ROSE = picture(1, 'above');
const TULIP = picture(2, 'below');
const inEmail = (name: string, { data, type }: TemplatePicture) => ({ name, type, data });
const BOTH = [inEmail('picture1', ROSE), inEmail('picture2', TULIP)];
const isPictures = ({ paths }: DatabaseStep) => paths[0]!.includes('/pictures');

const setUp = () => {
  const clock = new FakeClock();
  const store = new FakeJobDatabase(clock);
  const gmail = new FakeGmail(clock, 10_000);
  const setLimit = (dailyLimit: number) => store.put('settings/sending', { dailyLimit });
  setLimit(400);
  const account = { id: 'shop-id', email: 'shop@example.com' };
  store.put('settings/sender', { senderId: account.id });
  store.put('worker/state', { sentAt: [] });

  const putPictures = (id: string, pictures: TemplatePicture[]) =>
    pictures.forEach((one, index) => {
      store.put(`campaigns/${id}/pictures/${index + 1}`, { ...one });
    });
  const add = (id: string, names: string[], pictures: TemplatePicture[]) => {
    clock.advanceMinutes(1);
    store.put(`campaigns/${id}`, {
      status: 'running',
      confirmedAt: clock.now(),
      template: { ...EMPTY_TEMPLATE, subject: id, text: 'We have news.' },
      details: { name: 'Shop', address: '1 Main Street', email: 'shop@example.com', phone: '' },
      counts: newCounts(names.length),
      pictureCount: pictures.length,
    });
    putPictures(id, pictures);
    for (const name of names) {
      const person = { email: `${name}@example.com`, firstName: name, lastName: '' };
      const waiting = { status: 'waiting', attempts: 0, linkCode: `code${name}` };
      store.put(`campaigns/${id}/recipients/${name}`, { ...person, ...waiting });
      // The job checks that she is still a customer.
      store.put(`customers/${name}`, { linkCode: `code${name}` });
    }
  };
  /** One run. Also returns how often it looked for pictures. */
  const run = (watch: WatchSteps = () => {}, emailsLeft = 1000) => {
    let searches = 0;
    let problem: JobProblem | undefined;
    const database = store.connect((step, moment) => {
      if (moment === 'before' && isPictures(step)) searches += 1;
      watch(step, moment);
    });
    const sender = {
      send: (message: Parameters<typeof gmail.send>[0]) => gmail.send(message),
      emailsLeft: () => emailsLeft,
    };
    try {
      const siteAddress = 'https://shop.example.com';
      sendQueue({ database, gmail: sender, clock, siteAddress, account });
    } catch (error) {
      if (!(error instanceof JobError)) throw error;
      problem = error.problem;
    }
    return { searches, problem };
  };
  const campaign = (id = 'one') => store.data(`campaigns/${id}`)!;
  const statuses = (id = 'one') =>
    store.list(`campaigns/${id}/recipients`).map(({ status }) => status);
  const sent = () => gmail.sent.map(({ to, pictures }) => [to.split('@')[0], pictures]);
  return { clock, store, gmail, setLimit, putPictures, add, run, campaign, statuses, sent };
};
type World = ReturnType<typeof setUp>;

describe('EC-044 AC-4: sending pictures', () => {
  it('reads each picture once, and all 3 emails carry both', () => {
    const world = setUp();
    world.add('one', ['ana', 'bea', 'cleo'], [ROSE, TULIP]);
    let reads = 0;
    const count: WatchSteps = (step, moment) => {
      if (isPictures(step)) reads += moment === 'after' ? world.store.reads : -world.store.reads;
    };
    expect(world.run(count)).toEqual({ searches: 1, problem: undefined });
    expect(reads).toBe(2);
    expect(world.sent()).toEqual([
      ['ana', BOTH],
      ['bea', BOTH],
      ['cleo', BOTH],
    ]);
    for (const { html, text } of world.gmail.sent) {
      expect(html.match(/src="[^"]*"/g)).toEqual(['src="cid:picture1"', 'src="cid:picture2"']);
      expect(text).toContain('Picture: Picture 1\n\nWe have news.\n\nPicture: Picture 2');
    }
    expect(world.campaign()['status']).toBe('finished');
    expect(world.campaign()).not.toHaveProperty('problem');
  });

  it('does not read them again for more recipients than one search finds', () => {
    const world = setUp();
    const names = Array.from({ length: 45 }, (_, index) => `c${100 + index}`);
    world.add('one', names, [ROSE]);
    expect(world.run().searches).toBe(1);
    expect(world.sent()).toEqual(names.map((name) => [name, [inEmail('picture1', ROSE)]]));
  });

  it('sends each of several campaigns with its own pictures', () => {
    const world = setUp();
    world.add('one', ['ana'], [ROSE]);
    world.add('two', ['bea'], []);
    world.add('three', ['cleo'], [TULIP, ROSE]);
    expect(world.run().searches).toBe(2);
    expect(world.sent()).toEqual([
      ['ana', [inEmail('picture1', ROSE)]],
      ['bea', undefined],
      ['cleo', [inEmail('picture1', TULIP), inEmail('picture2', ROSE)]],
    ]);
  });
});

describe('EC-044 AC-5: reads no picture', () => {
  it.each<[string, (world: World) => unknown]>([
    ['the queue is empty', ({ store }) => store.put('campaigns/one', { status: 'finished' })],
    [
      'the daily limit is reached',
      ({ setLimit, store, clock }) => {
        setLimit(1);
        store.put('worker/state', { sentAt: [clock.now()] });
      },
    ],
    [
      'nobody is waiting',
      ({ store, clock }) =>
        store.put('campaigns/one/recipients/ana', { status: 'sending', sendingAt: clock.now() }),
    ],
  ])('when %s', (_name, change) => {
    const world = setUp();
    world.add('one', ['ana'], [ROSE]);
    change(world);
    expect(world.run()).toEqual({ searches: 0, problem: undefined });
    expect(world.sent()).toEqual([]);
  });

  it('when Gmail has no emails left', () => {
    const world = setUp();
    world.add('one', ['ana'], [ROSE]);
    expect(world.run(undefined, 0)).toEqual({ searches: 0, problem: undefined });
    expect(world.statuses()).toEqual(['waiting']);
  });

  it('when the limit is reached by an earlier campaign', () => {
    const world = setUp();
    world.setLimit(1);
    world.add('one', ['ana'], []);
    world.add('two', ['bea'], [ROSE]);
    expect(world.run().searches).toBe(0);
    expect(world.sent()).toEqual([['ana', undefined]]);
  });
});

describe('EC-044, EC-028: when nobody may get the email', () => {
  const NAMES = Array.from({ length: 45 }, (_, index) => `c${100 + index}`);

  it('reads the pictures once in a run in which everybody is skipped', () => {
    const world = setUp();
    world.add('one', NAMES, [ROSE, TULIP]);
    // They were deleted, and others have their addresses now.
    for (const name of NAMES) world.store.put(`customers/${name}`, { linkCode: 'another' });
    expect(world.run()).toEqual({ searches: 1, problem: undefined });
    expect(world.sent()).toEqual([]);
    expect(world.statuses()).toEqual(NAMES.map(() => 'skipped'));
    expect(world.campaign()['status']).toBe('finished');
  });

  it('reads the pictures of only one campaign when there are too many open requests', () => {
    const world = setUp();
    world.add('one', NAMES, [ROSE]);
    world.add('two', ['ana'], [TULIP]);
    // Nobody can know whom these requests concern, so they stay open.
    for (let index = 0; index < 100; index++) {
      const at = world.clock.now();
      world.store.put(`unsubscribes/code${index}`, { at, applied: false });
      world.store.put(`unsubscribeLinks/code${index}`, { customerIds: 'damaged' });
    }
    expect(world.run()).toEqual({ searches: 1, problem: 'damaged-record' });
    expect(world.sent()).toEqual([]);
    expect(world.statuses()).toEqual(NAMES.map(() => 'waiting'));
    expect(world.statuses('two')).toEqual(['waiting']);
  });
});

describe('EC-044: the time for reading the pictures', () => {
  it.each([
    [4.4, ['sent']],
    [4.5, ['waiting']],
  ])('counts for the run (%d minutes)', (minutes, expected) => {
    const world = setUp();
    world.add('one', ['ana'], [ROSE]);
    world.run((step, moment) => {
      if (isPictures(step) && moment === 'after') world.clock.advanceMinutes(minutes);
    });
    // It is not a part of the minute between "sending" and Gmail.
    expect(world.statuses()).toEqual(expected);
    expect(world.sent()).toHaveLength(expected[0] === 'sent' ? 1 : 0);
  });
});

describe('EC-044 AC-6: a picture that cannot be read', () => {
  const setUpDamaged = () => {
    const world = setUp();
    world.add('one', ['ana', 'bea'], [ROSE, TULIP]);
    world.add('two', ['cleo'], [ROSE]);
    world.store.put('campaigns/one/pictures/2', {});
    return world;
  };

  it('sends nothing for that campaign, saves why only once, and sends the others', () => {
    const world = setUpDamaged();
    expect(world.run().problem).toBe('damaged-pictures');
    expect(world.sent()).toEqual([['cleo', [inEmail('picture1', ROSE)]]]);
    expect(world.statuses()).toEqual(['waiting', 'waiting']);
    expect(world.campaign()).toMatchObject({
      status: 'running',
      counts: newCounts(2),
      problem: 'damaged-pictures',
    });
    expect(world.campaign('two')).not.toHaveProperty('problem');
    const { writes } = world.store;
    for (let runs = 0; runs < 3; runs++) {
      world.clock.advanceMinutes(10);
      expect(world.run()).toEqual({ searches: 1, problem: 'damaged-pictures' });
    }
    // Only the 3 reports of the account.
    expect(world.store.writes).toBe(writes + 3);
    expect(world.store.list('campaigns/one/recipients')).toMatchObject([
      { status: 'waiting', attempts: 0 },
      { status: 'waiting', attempts: 0 },
    ]);
  });

  it('sends everything and removes the problem when the pictures are back', () => {
    const world = setUpDamaged();
    world.run();
    world.putPictures('one', [ROSE, TULIP]);
    expect(world.run().problem).toBeUndefined();
    expect(world.sent().slice(1)).toEqual([
      ['ana', BOTH],
      ['bea', BOTH],
    ]);
    expect(world.campaign()).toMatchObject({
      status: 'finished',
      counts: { ...newCounts(2), sent: 2 },
      problem: null,
    });
  });

  it('a lost answer is not a damaged picture: the run ends, and the next one sends', () => {
    const world = setUp();
    world.add('one', ['ana'], [ROSE]);
    const lose: WatchSteps = (step) => {
      if (isPictures(step)) throw new JobError('no-answer');
    };
    expect(world.run(lose).problem).toBe('no-answer');
    expect(world.statuses()).toEqual(['waiting']);
    expect(world.campaign()).not.toHaveProperty('problem');
    expect(world.run().problem).toBeUndefined();
    expect(world.statuses()).toEqual(['sent']);
  });
});

describe('EC-044: a run with pictures that is interrupted at any place', () => {
  /** The problem of an earlier run is still saved, so this run also removes it. */
  const setUpProblem = () => {
    const world = setUp();
    world.add('one', ['ana', 'bea'], [ROSE, TULIP]);
    world.store.put('campaigns/one', { ...world.campaign(), problem: 'damaged-pictures' });
    return world;
  };
  const PLACES = (() => {
    let count = 0;
    setUpProblemAndRun(() => (count += 1));
    return Array.from({ length: count }, (_, place) => place);
  })();
  function setUpProblemAndRun(watch: WatchSteps) {
    const world = setUpProblem();
    world.run(watch);
    return world;
  }

  it.each(['stops', 'loses one answer', 'meets another run'])(
    'sends each email once and with both pictures when it %s there',
    (how) => {
      expect(PLACES.length).toBeGreaterThan(15);
      for (const place of PLACES) {
        const world = setUpProblem();
        let count = 0;
        world.run(({ kind }) => {
          const isHere = count++ === place;
          if (how === 'stops' && count > place) throw new JobError('no-answer');
          if (how === 'loses one answer' && isHere) {
            throw new JobError(kind === 'save' ? 'maybe-saved' : 'no-answer');
          }
          if (how === 'meets another run' && isHere) world.run();
        });
        for (let runs = 0; runs < 2; runs++) {
          world.clock.advanceMinutes(11);
          expect(world.run().problem).toBeUndefined();
        }
        const names = world.sent().map(([name]) => name);
        expect(new Set(names).size).toBe(names.length);
        expect(world.sent().map(([, pictures]) => pictures)).toEqual(names.map(() => BOTH));
        expect(world.campaign()['status']).toBe('finished');
        const sent = world.statuses().filter((status) => status === 'sent');
        const uncertain = world.statuses().filter((status) => status === 'uncertain');
        expect(sent.length + uncertain.length).toBe(2);
      }
    },
  );
});
