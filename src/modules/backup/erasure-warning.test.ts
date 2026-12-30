/**
 * EC-034: a customer is deleted at every possible step of a backup, and the real cloud job finishes
 * erasing her at every possible step after that.
 */
import { expect, it } from 'vitest';
import { FakeBackups } from '../../adapters/fakes/fake-backups.ts';
import { FakeClock } from '../../adapters/fakes/fake-clock.ts';
import { FakeJobDatabase } from '../../adapters/fakes/fake-job-database.ts';
import { newCounts } from '../campaigns/counts.ts';
import { eraseCustomers } from '../sending/erase-customers.ts';
import { JobError } from '../sending/job-problem.ts';
import { makeBackup, type BackupFile } from './backup.ts';

/** Nobody else ever has this name. */
const NAME = 'Oldana';
const CODE = 'ab';
const REQUEST = `erasures/${CODE}`;
/** The run of the job ends in the middle of its work. */
const CRASH = new Error('The program is gone.');
const PATHS = [
  ...['customers/here', 'customers/there', 'customers/bea', REQUEST, `unsubscribeLinks/${CODE}`],
  ...['done', 'draft', 'open', 'stopped'].flatMap((id) => [
    `campaigns/${id}`,
    ...['here', 'there', 'bea'].map((person) => `campaigns/${id}/recipients/${person}`),
  ]),
];

type Story = 'stays away' | 'moved before' | 'is added again';

class World {
  readonly clock = new FakeClock();
  readonly store = new FakeJobDatabase(this.clock);
  readonly backups = new FakeBackups();
  readonly #story: Story;

  constructor(story: Story) {
    this.#story = story;
    const isMoved = story === 'moved before';
    const customerIds = isMoved ? ['here', 'there'] : ['here'];
    this.store.put(`unsubscribeLinks/${CODE}`, { customerIds });
    this.#person(`customers/${isMoved ? 'there' : 'here'}`, NAME, CODE);
    this.#person('customers/bea', 'Bea', 'ef');
    this.#campaign('done', 'finished', { sent: 2 });
    this.#campaign('draft', 'draft', {});
    this.#campaign('open', 'running', {});
    this.#campaign('stopped', 'cancelled', { sent: 2 });
    this.copy();
  }

  #person(path: string, firstName: string, linkCode: string, status?: string): void {
    const fields = { email: 'one@example.com', firstName, lastName: '', linkCode };
    this.store.put(path, { ...fields, ...(status && { status, attempts: 0 }) });
  }

  #campaign(id: string, status: string, counts: object): void {
    this.store.put(`campaigns/${id}`, { status, counts: { ...newCounts(2), ...counts } });
    const result = 'sent' in counts ? 'sent' : 'waiting';
    // The oldest campaign has her under her first address.
    const isLater = this.#story === 'moved before' && id !== 'done';
    this.#person(`campaigns/${id}/recipients/${isLater ? 'there' : 'here'}`, NAME, CODE, result);
    this.#person(`campaigns/${id}/recipients/bea`, 'Bea', 'ef', result);
  }

  /** The backup sees what the panel and the job saved. */
  copy(): void {
    this.backups.records.clear();
    for (const path of PATHS) {
      const data = this.store.data(path);
      if (data) this.backups.records.set(path, data);
    }
  }

  /** What the panel does. */
  delete(): void {
    const customerId = this.#story === 'moved before' ? 'there' : 'here';
    this.store.remove(`customers/${customerId}`);
    this.store.put(REQUEST, { customerId, requestedAt: this.clock.now(), done: false });
    if (this.#story === 'is added again') this.#person('customers/here', 'Newana', 'cd');
    this.copy();
  }

  /** Stops after this many of its steps. */
  runJob(steps = Infinity): void {
    let left = steps;
    const database = this.store.connect((_step, moment) => {
      if (moment === 'before' && left-- <= 0) throw CRASH;
    });
    try {
      eraseCustomers(database, this.clock);
    } catch (error) {
      if (error !== CRASH && !(error instanceof JobError)) throw error;
    }
    this.copy();
  }

  finishJob(): void {
    // Long enough that no draft can still get her.
    this.clock.advanceMinutes(10);
    this.runJob();
  }

  async backup() {
    const result = await makeBackup(this, () => true);
    if (result.status !== 'ready') throw new Error(`The backup is "${result.status}".`);
    const text = result.parts.join('');
    const request = (JSON.parse(text) as BackupFile).records.erasures[0];
    return {
      isNamed: text.includes(NAME),
      request: request && (request.data['done'] === true ? 'done' : 'open'),
      hasWarning: result.hasOpenErasures,
    };
  }
}

it.each<Story>(['stays away', 'moved before', 'is added again'])(
  'EC-034: warns exactly when it must, at every moment, when she %s',
  async (story) => {
    const calm = new World(story);
    await calm.backup();
    const steps = calm.backups.steps.length;
    // The requests are read in the last step.
    expect(calm.backups.steps.at(-1)).toBe('page erasures');

    const wrong: object[] = [];
    const seen = new Set<string>();
    // Step 0 is before the backup, and the one after the last is after it.
    for (let deletedAt = 0; deletedAt <= steps + 1; deletedAt++) {
      for (let doneAt = deletedAt; doneAt <= steps + 1; doneAt++) {
        const world = new World(story);
        const at = (step: number) => {
          if (step === deletedAt) world.delete();
          // Until it finishes, the job has done only a part.
          if (step > deletedAt && step < doneAt) world.runJob((step + doneAt) % 9);
          if (step === doneAt) world.finishJob();
        };
        let step = 0;
        at(step);
        world.backups.before = () => at((step += 1));
        const found = await world.backup();
        const isKnown = deletedAt <= steps;
        const expected = isKnown && (found.isNamed || found.request === 'open');
        if ((found.request !== undefined) !== isKnown || found.hasWarning !== expected) {
          wrong.push({ deletedAt, doneAt, ...found });
        }
        seen.add(`${found.isNamed ? 'named' : 'not named'}, ${found.request ?? 'no request'}`);

        // The advice is to make a new one later. Then the warning must be gone.
        world.backups.before = () => {};
        at(steps + 1);
        const later = await world.backup();
        if (later.isNamed || later.hasWarning || later.request !== 'done') {
          wrong.push({ deletedAt, doneAt, later });
        }
      }
    }
    expect(wrong).toEqual([]);
    // Every case really happened.
    expect([...seen].sort()).toEqual([
      ...['named, done', 'named, no request', 'named, open'],
      ...['not named, done', 'not named, open'],
    ]);
  },
);

it('EC-034: keeps warning while a damaged entry stops the job from erasing her', async () => {
  const world = new World('stays away');
  const path = 'campaigns/done/recipients/here';
  const { linkCode, ...damaged } = world.store.data(path)!;
  expect(linkCode).toBe(CODE);
  world.store.put(path, damaged);
  world.delete();
  world.finishJob();
  expect(await world.backup()).toEqual({ isNamed: true, request: 'open', hasWarning: true });
});
