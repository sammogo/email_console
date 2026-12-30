/**
 * EC-035: the real cloud job works on the same records as the restore, before, during and after it.
 * People move, unsubscribe and are deleted at any moment, and the restore stops at any step.
 */
import { describe, expect, it } from 'vitest';
import { FakeClock } from '../../adapters/fakes/fake-clock.ts';
import { FakeJobDatabase } from '../../adapters/fakes/fake-job-database.ts';
import {
  fakeCampaign,
  fakeCode,
  fakeCounts,
  fakeCustomer,
  fakeDraft,
  fakeId,
  fakeRecipient,
  hashOf,
} from '../../adapters/fakes/fake-records.ts';
import { isSame } from '../../shared/is-same.ts';
import { JobError } from '../sending/job-problem.ts';
import { sendQueue } from '../sending/send-queue.ts';
import { carryOver, readEntry } from '../suppression/do-not-send.ts';
import {
  makeBackup,
  type PageQuery,
  type RestoreStep,
  type RestoreStore,
  type SavedRecord,
} from './backup.ts';
import { planRestore } from './plan-restore.ts';
import { openBackup, type OpenedBackup } from './read-backup.ts';
import { summarize } from './restore-summary.ts';
import { restore, type RestoreResult } from './restore.ts';

type Fields = Record<string, unknown>;
type Random = (below: number) => number;

const DAY = 24 * 60;
const PEOPLE = ['p0', 'p1', 'p2'];
const ADDRESSES = ['a0', 'a1', 'a2', 'a3', 'a4'];
const ACCOUNT = { id: 'shop-id', email: 'shop@example.com' };
const COLLECTIONS = [
  ...['customers', 'unsubscribeLinks', 'suppressions', 'unsubscribes', 'movedAddresses'],
  ...['erasures', 'campaigns', 'settings', 'worker'],
];
const sha256 = (text: string) => Promise.resolve(hashOf(text));
const always = () => true;
const customerAt = (address: string) => `customers/${fakeId(address)}`;
const blockAt = (id: string) => `suppressions/${id}`;

/** Always the same numbers for the same story. */
const randomOf = (seed: number): Random => {
  let state = seed;
  return (below) => {
    state = (state * 48_271) % 2_147_483_647;
    return state % below;
  };
};

/** One database, changed in the way of the panel, the unsubscribe page and the cloud job. */
class World implements RestoreStore {
  readonly #clock: FakeClock;
  readonly job: FakeJobDatabase;
  readonly people = new Map<string, { address: string; code: string; isHere: boolean }>();
  readonly unsubscribed = new Set<string>();
  /** Every email that Gmail accepted. */
  readonly emails: { campaign: string; address: string }[] = [];
  /** The link codes of everybody whose name a restore saved although her request was there. */
  readonly broughtBack: string[] = [];
  /** How many records all restores saved. */
  saves = 0;
  /** Called before each step of a restore. */
  before: () => void = () => {};

  constructor(clock: FakeClock) {
    this.#clock = clock;
    this.job = new FakeJobDatabase(clock);
  }

  records(collection: string): SavedRecord[] {
    return this.job
      .find({ collection, limit: Infinity, after: '' })
      .map(({ path, data }) => ({ path, data }));
  }

  clone(): World {
    const other = new World(this.#clock);
    const lists = this.records('campaigns').map(({ path }) => `${path}/recipients`);
    for (const { path, data } of [...COLLECTIONS, ...lists].flatMap((one) => this.records(one))) {
      other.job.put(path, data);
    }
    for (const [name, one] of this.people) other.people.set(name, { ...one });
    for (const name of this.unsubscribed) other.unsubscribed.add(name);
    return other;
  }

  count = (collection: string) => Promise.resolve(this.records(collection).length);
  readPage({ collection, limit, orderBy, after }: PageQuery): Promise<SavedRecord[]> {
    const keyOf = ({ path, data }: SavedRecord) =>
      `${orderBy ? String(data[orderBy]) : ''} ${path}`;
    const page = this.records(collection)
      .filter((one) => !after || keyOf(one) > keyOf(after))
      .sort((a, b) => (keyOf(a) < keyOf(b) ? -1 : 1));
    return Promise.resolve(page.slice(0, limit));
  }
  read(path: string): Promise<SavedRecord | undefined> {
    const data = this.job.data(path);
    return Promise.resolve(data && { path, data });
  }
  async change<T>(work: (step: RestoreStep) => Promise<T>): Promise<T> {
    this.before();
    const changes = new Map<string, Fields | undefined>();
    const result = await work({
      read: (path) => Promise.resolve(this.job.data(path)),
      save: (path, data) => void changes.set(path, data),
      saveWithTime: (path, data, field) =>
        void changes.set(path, { ...data, [field]: this.#clock.now() }),
      remove: (path) => void changes.set(path, undefined),
    });
    this.saves += changes.size;
    for (const [path, data] of changes) {
      const code = data?.['linkCode'] as string;
      const isPerson =
        path.startsWith('customers/') || (path.includes('/recipients/') && data?.['email']);
      if (isPerson && this.job.data(`erasures/${code}`)) this.broughtBack.push(code);
      if (data) this.job.put(path, data);
      else this.job.remove(path);
    }
    return result;
  }

  #add(address: string, code: string) {
    this.job.put(customerAt(address), fakeCustomer(address, { linkCode: code }));
    this.job.put(`unsubscribeLinks/${code}`, { customerIds: [fakeId(address)] });
  }

  /** What the panel needs before it can send. */
  open() {
    this.job.put('settings/sending', { dailyLimit: 100 });
    this.job.put('settings/sender', { senderId: ACCOUNT.id });
  }

  start(codeOf: () => string) {
    this.open();
    this.job.put('worker/state', { sentAt: [] });
    PEOPLE.forEach((name, index) => {
      const [address, code] = [ADDRESSES[index]!, codeOf()];
      this.people.set(name, { address, code, isHere: true });
      this.#add(address, code);
    });
  }

  /** The addresses that a new campaign would go to. */
  reachable(): string[] {
    return ADDRESSES.filter(
      (address) => this.job.data(customerAt(address)) && !this.job.data(blockAt(fakeId(address))),
    );
  }

  confirm(id: string) {
    const list = this.reachable();
    if (list.length === 0) return;
    const template = { ...(fakeCampaign(id, 'running')['template'] as Fields), subject: id };
    this.job.put(
      `campaigns/${id}`,
      fakeCampaign(id, 'running', {
        ...{ template, counts: fakeCounts(list.length), confirmedAt: this.#clock.now() },
      }),
    );
    for (const address of list) {
      const { linkCode } = this.job.data(customerAt(address))!;
      this.job.put(
        `campaigns/${id}/recipients/${fakeId(address)}`,
        fakeRecipient(address, 'waiting', { linkCode, attempts: 0 }),
      );
    }
  }

  /** One run of the job, in which Google can stop the program after some emails. */
  run(stopAfter = Infinity) {
    let left = stopAfter;
    const send = ({ to, subject }: { to: string; subject: string }) => {
      this.emails.push({ campaign: subject, address: to.split('@')[0]! });
      if (--left < 0) throw new Error('Nobody knows whether it was sent.');
    };
    try {
      sendQueue({
        database: this.job,
        gmail: { emailsLeft: () => 100, send },
        ...{ clock: this.#clock, siteAddress: 'https://shop.example.com', account: ACCOUNT },
      });
    } catch (error) {
      if (!(error instanceof JobError)) throw error;
    }
  }

  /** Deletes a customer, or adds her again with a new link code. */
  addOrDelete(name: string, codeOf: () => string) {
    const one = this.people.get(name)!;
    if (!one.isHere) {
      if (this.job.data(customerAt(one.address))) return;
      Object.assign(one, { isHere: true, code: codeOf() });
      this.#add(one.address, one.code);
      return;
    }
    this.job.remove(customerAt(one.address));
    const customerId = fakeId(one.address);
    const request = { customerId, requestedAt: this.#clock.now(), done: false };
    if (!this.job.data(`erasures/${one.code}`)) this.job.put(`erasures/${one.code}`, request);
    one.isHere = false;
  }

  /** Something that the owner, a customer or the job does. */
  step(random: Random, codeOf: () => string) {
    const name = PEOPLE[random(PEOPLE.length)]!;
    const one = this.people.get(name)!;
    const from = fakeId(one.address);
    const linked = () => this.job.data(`unsubscribeLinks/${one.code}`)!['customerIds'] as string[];
    const action = random(9);
    if (action <= 1) {
      const address = ADDRESSES[random(ADDRESSES.length)]!;
      if (!one.isHere || this.job.data(customerAt(address))) return;
      const entryOf = (id: string) => {
        const data = this.job.data(blockAt(id));
        return data && readEntry(data);
      };
      const block = carryOver(entryOf(from), entryOf(fakeId(address)));
      const ids = [...new Set([...linked(), from, fakeId(address)])];
      this.#add(address, one.code);
      this.job.remove(customerAt(one.address));
      this.job.put(`movedAddresses/${from}`, { linkCode: one.code });
      this.job.put(`unsubscribeLinks/${one.code}`, { customerIds: ids });
      if (block) this.job.put(blockAt(fakeId(address)), block as Fields);
      one.address = address;
    } else if (action === 2) {
      if (!one.isHere) return;
      for (const id of [from, ...linked()]) {
        const entry = this.job.data(blockAt(id));
        if (entry?.['unsubscribedAt']) continue;
        const reason = { unsubscribedAt: this.#clock.now(), unsubscribedVia: 'owner' };
        this.job.put(blockAt(id), { ...entry, ...reason });
      }
      this.unsubscribed.add(name);
    } else if (action === 3) {
      const path = `unsubscribes/${one.code}`;
      // Without a link, the rules refuse it. That happens only after everything was lost.
      if (this.job.data(path) || !this.job.data(`unsubscribeLinks/${one.code}`)) return;
      this.job.put(path, { at: this.#clock.now(), applied: false });
      this.unsubscribed.add(name);
    } else if (action === 4) {
      this.addOrDelete(name, codeOf);
    } else if (action === 5) this.confirm(`c${codeOf()}`);
    else if (action === 6) {
      const entry = this.job.data(blockAt(from));
      this.job.put(blockAt(from), { bouncedAt: this.#clock.now(), ...entry });
    } else this.run(random(4));
    this.#clock.advanceMinutes(random(3) * 7);
  }
}

const open = async (world: World, clock: FakeClock): Promise<OpenedBackup> => {
  const made = await makeBackup({ backups: world, clock }, always);
  if (made.status !== 'ready') throw new Error(made.status);
  const opened = await openBackup(new Blob(made.parts), sha256);
  // A file that the app itself made is never refused.
  if (opened.status !== 'opened') throw new Error(opened.status);
  return opened.backup;
};

async function play(story: number) {
  const random = randomOf(story * 7_919);
  let codes = 0;
  const codeOf = () => fakeCode(`${story} ${(codes += 1)}`);
  const clock = new FakeClock();
  const common = new World(clock);
  common.start(codeOf);
  for (let turn = random(8); turn > 0; turn--) common.step(random, codeOf);

  // The current database goes on after the backup, or everything was lost. Sometimes the backup
  // has a story of its own, as when an older one was restored before.
  const old = common.clone();
  const hasOwnStory = random(3) === 0;
  if (hasOwnStory) for (let turn = random(6); turn > 0; turn--) old.step(random, codeOf);
  const backup = await open(old, clock);
  const isLost = random(3) === 0;
  const now = isLost ? new World(clock) : common.clone();
  if (isLost) {
    now.open();
    // She remembers nothing, but the people and their requests are the same.
    for (const [name, one] of old.people) now.people.set(name, { ...one, isHere: false });
  } else for (let turn = random(8); turn > 0; turn--) now.step(random, codeOf);
  // EC-046: or she adds some of them again by hand, with new link codes, and deletes some of those.
  const isByHand = isLost && random(3) > 0;
  let byOldAddress = 0;
  if (isByHand) {
    // Her list can be older than the backup, with an address that somebody has left since.
    const inUse = new Set(backup.records.customers.map(({ path }) => path));
    for (const one of now.people.values()) {
      const link = old.job.data(`unsubscribeLinks/${one.code}`)!;
      const free = ADDRESSES.filter(
        (address) =>
          (link['customerIds'] as string[]).includes(fakeId(address)) &&
          !inUse.has(customerAt(address)),
      );
      if (free.length === 0 || random(4) === 0) continue;
      one.address = free[random(free.length)]!;
      byOldAddress += 1;
    }
    for (const name of PEOPLE) if (random(4) > 0) now.addOrDelete(name, codeOf);
    for (let turn = random(8); turn > 0; turn--) now.step(random, codeOf);
    for (const [name, { isHere }] of now.people) {
      if (isHere && random(2) === 0) now.addOrDelete(name, codeOf);
    }
  }
  const isQuiet = isLost && !isByHand;
  /** Who had been deleted by then with a code that the backup does not know, and her code in it. */
  const deletedByHand = isByHand
    ? [...old.people].flatMap(([name, { address, code, isHere }]) => {
        const later = now.people.get(name)!;
        const isDeleted = !later.isHere && now.job.data(`erasures/${later.code}`) !== undefined;
        return isHere && isDeleted ? [{ address, code }] : [];
      })
    : [];

  const earlier = new Set(backup.records.campaigns.map(({ path }) => path.split('/')[1]!));
  const returning = [...earlier].filter((id) => !now.job.data(`campaigns/${id}`));
  const services = { backups: now, clock, sha256 };
  const early = new Set([...old.unsubscribed, ...now.unsubscribed]);
  const isProtected = (address: string) =>
    [...early, ...now.unsubscribed].some((name) =>
      [old, now].some((side) => side.people.get(name)!.address === address),
    );
  const customerCodes = () =>
    new Set(now.records('customers').map(({ data }) => data['linkCode'] as string));
  const before = customerCodes();
  /** EC-046: the link codes of everybody who was deleted on one of the sides. */
  const deletedCodes = () =>
    [...backup.records.erasures, ...now.records('erasures')].map(({ path }) => path.split('/')[1]!);
  const wrong: string[] = [];
  const run = async (stopAfter: number, isBusy: boolean): Promise<RestoreResult> => {
    let left = stopAfter;
    now.before = () => {
      if (--left < 0) throw new Error('The connection is lost.');
      if (isBusy && !isQuiet && random(2) === 0) now.step(random, codeOf);
    };
    const plan = await planRestore(services, backup, always);
    if (isBusy && !isQuiet) now.step(random, codeOf);
    const savesBefore = now.saves;
    const result = await restore(services, plan!, always, () => {});
    now.before = () => {};
    // The owner sees exactly the number of records that are saved, unless somebody else works too.
    const { writes } = summarize(plan!);
    const saved = now.saves - savesBefore;
    if (!isBusy && (result.status === 'done' ? saved !== writes : saved > writes)) {
      wrong.push(`${saved} records were saved, but the summary says ${writes}`);
    }
    return result;
  };
  /** A new campaign to everybody who can be reached, and then all open emails of some days. */
  const send = (id: string): string[] => {
    const start = now.emails.length;
    now.confirm(id);
    for (let turn = 0; turn < 3; turn++) {
      now.run();
      clock.advanceMinutes(DAY + 10);
    }
    return now.emails.slice(start).map(({ address }) => address);
  };

  /** Whoever unsubscribed or bounced on one of the sides. */
  const listed = [old, now].flatMap((side) => side.records('suppressions'));
  const reachable = new Set(now.reachable());
  const stopped = await run(random(8), false);
  if (stopped.status === 'failed') {
    for (const address of send('stopped')) {
      if (isProtected(address) && !reachable.has(address)) wrong.push(`${address} after a stop`);
    }
  }
  const { status } = await run(Infinity, true);
  if (status !== 'done') wrong.push(`the restore is "${status}"`);
  for (const { path, data } of listed) {
    const names = Object.keys(now.job.data(path) ?? {});
    // Every reason stays.
    if (Object.keys(data).some((name) => !names.includes(name))) wrong.push(`${path} is gone`);
  }
  const deleted = deletedCodes();
  for (const code of deleted) {
    if (customerCodes().has(code) && !before.has(code)) wrong.push(`${code} came back`);
  }
  for (const { address, code } of deletedByHand) {
    if (customerCodes().has(code)) wrong.push(`${address} came back with her old code`);
    for (const id of returning) {
      for (const { path, data } of now.records(`campaigns/${id}/recipients`)) {
        if (data['linkCode'] === code && data['email'] !== '') wrong.push(`${path} names her`);
      }
    }
  }
  // Everybody else is there, unless somebody has one of her addresses, or had it and was deleted.
  const taken = new Set(
    [...now.records('erasures'), ...now.records('movedAddresses')].flatMap(({ path, data }) => {
      const code = (data['linkCode'] as string | undefined) ?? path.split('/')[1]!;
      return (now.job.data(`unsubscribeLinks/${code}`)?.['customerIds'] ?? []) as string[];
    }),
  );
  for (const { path, data } of backup.records.customers) {
    const isThere = now.job.data(path) || customerCodes().has(data['linkCode'] as string);
    const link = old.job.data(`unsubscribeLinks/${data['linkCode'] as string}`)!;
    const isTaken = (link['customerIds'] as string[]).some((id) => taken.has(id));
    if (!isThere && !isTaken) wrong.push(`${path} is missing`);
  }
  if (!isLost && !hasOwnStory) {
    // Nothing was ever lost, so only her own request can leave somebody out or erase her entry.
    const asked = new Set<unknown>(deleted);
    for (const { path, data } of backup.records.customers) {
      const isThere = now.job.data(path) || customerCodes().has(data['linkCode'] as string);
      if (!isThere && !asked.has(data['linkCode'])) wrong.push(`${path} is left out by mistake`);
    }
    for (const id of returning) {
      for (const { path, data } of now.records(`campaigns/${id}/recipients`)) {
        if (data['isErased'] && !asked.has(data['linkCode'])) wrong.push(`${path} is erased`);
      }
    }
  }
  const reached = send('after');
  // The job has erased everybody, also in campaigns that are older than her request.
  const gone = new Set<unknown>(deleted.filter((code) => !customerCodes().has(code)));
  for (const { path } of now.records('campaigns')) {
    for (const { path: entry, data } of now.records(`${path}/recipients`)) {
      if (gone.has(data['linkCode']) && data['isErased'] !== true) wrong.push(`${entry} is named`);
    }
  }
  const later = await makeBackup({ backups: now, clock }, always);
  // Then a later backup has no warning about somebody who was deleted.
  // The one exception: she was there with two addresses, and only one of them was deleted.
  const isHalfDeleted = now
    .records('erasures')
    .some(({ path }) => customerCodes().has(path.split('/')[1]!));
  if (later.status !== 'ready' || later.hasOpenErasures !== isHalfDeleted) {
    wrong.push('the warning of the later backup');
  }
  for (const code of now.broughtBack) wrong.push(`${code} was saved after she was deleted`);
  for (const address of reached) {
    if (isProtected(address)) wrong.push(`${address} after the restore`);
  }
  for (const id of returning) {
    if (now.emails.some(({ campaign }) => campaign === id)) wrong.push(`${id} was sent again`);
    const people = now.records(`campaigns/${id}/recipients`).map(({ data }) => data['status']);
    const count = (status: string) => people.filter((one) => one === status).length;
    const counts = { sent: 0, failed: 0, uncertain: 0, skipped: 0 };
    for (const name of Object.keys(counts) as (keyof typeof counts)[]) counts[name] = count(name);
    const saved = now.job.data(`campaigns/${id}`)!['counts'];
    if (!isSame(saved, { total: people.length, ...counts })) wrong.push(`the numbers of ${id}`);
  }
  const keys = [...common.emails, ...now.emails].map((one) => `${one.campaign} ${one.address}`);
  if (new Set(keys).size < keys.length) wrong.push('a second email of a campaign');
  // The job itself can make another backup of all this, and it can be opened too.
  await open(now, clock);
  return {
    ...{ wrong, isLost, reached: reached.length, returning: returning.length },
    ...{ deleted: gone.size, byHand: deletedByHand.length, byOldAddress },
    isStopped: stopped.status === 'failed',
    isProtecting: old.unsubscribed.size + now.unsubscribed.size > 0,
  };
}

describe('EC-035: a campaign that came back as cancelled', () => {
  const PATH = 'campaigns/may';
  const entry = (world: World, name: string) =>
    world.job.data(`${PATH}/recipients/${fakeId(name)}`);
  const restoreInto = async (now: World, from: World, clock: FakeClock) => {
    const services = { backups: now, clock, sha256 };
    const plan = await planRestore(services, await open(from, clock), always);
    expect(await restore(services, plan!, always, () => {})).toEqual({ status: 'done' });
    return summarize(plan!);
  };
  const setUp = async () => {
    const clock = new FakeClock();
    const before = new World(clock);
    const counts = fakeCounts(4, { sent: 1 });
    before.job.put(PATH, fakeCampaign('May', 'running', { counts }));
    const statuses = { ana: 'sent', bea: 'waiting', cleo: 'waiting', dora: 'sending' };
    for (const [name, status] of Object.entries(statuses)) {
      before.job.put(customerAt(name), fakeCustomer(name));
      before.job.put(`unsubscribeLinks/${fakeCode(name)}`, { customerIds: [fakeId(name)] });
      before.job.put(`${PATH}/recipients/${fakeId(name)}`, fakeRecipient(name, status));
    }
    const now = new World(clock);
    await restoreInto(now, before, clock);
    now.open();
    return { clock, before, now };
  };
  const CANCELLED = { status: 'cancelled', counts: fakeCounts(4, { sent: 1, uncertain: 1 }) };

  it('erases a deleted customer there too, and keeps the total', async () => {
    const { clock, now } = await setUp();
    expect(now.job.data(PATH)).toMatchObject(CANCELLED);
    now.job.remove(customerAt('bea'));
    const request = { customerId: fakeId('bea'), requestedAt: clock.now(), done: false };
    now.job.put(`erasures/${fakeCode('bea')}`, request);
    // The first look can come too early for a draft, so the job looks twice.
    now.run();
    clock.advanceMinutes(10);
    now.run();
    const erased = { email: '', firstName: '', lastName: '', isErased: true };
    expect(entry(now, 'bea')).toEqual(fakeRecipient('bea', 'cancelled', erased));
    expect(entry(now, 'cleo')).toEqual(fakeRecipient('cleo', 'cancelled'));
    expect(now.job.data(PATH)).toMatchObject(CANCELLED);
    expect(now.job.data(`erasures/${fakeCode('bea')}`)).toMatchObject({ done: true });
    expect(now.emails).toEqual([]);
    // A backup of this database is accepted, and brings back the same.
    const other = new World(clock);
    const summary = await restoreInto(other, now, clock);
    expect(summary.cancelled).toEqual(['May']);
    expect(other.records(`${PATH}/recipients`)).toEqual(now.records(`${PATH}/recipients`));
    expect(other.job.data(PATH)).toEqual(now.job.data(PATH));
  });

  it.each([false, true])(
    'EC-046: a request that only the backup has erases her here too, with "done" that was %s',
    async (done) => {
      // An older backup was restored first, so her name is in a campaign that is here.
      const { clock, now } = await setUp();
      const before = now.clone();
      for (const world of [before, now]) world.job.remove(customerAt('bea'));
      const request = { customerId: fakeId('bea'), requestedAt: clock.now(), done };
      before.job.put(`erasures/${fakeCode('bea')}`, request);
      const summary = await restoreInto(now, before, clock);
      expect(summary.tallies.erasures.add).toBe(1);
      expect(entry(now, 'bea')).toMatchObject({ firstName: 'bea' });
      const warns = async () => {
        const made = await makeBackup({ backups: now, clock }, always);
        return made.status === 'ready' && made.hasOpenErasures;
      };
      expect(await warns()).toBe(true);
      now.run();
      clock.advanceMinutes(10);
      now.run();
      expect(entry(now, 'bea')).toMatchObject({ firstName: '', isErased: true });
      expect(entry(now, 'cleo')).toEqual(fakeRecipient('cleo', 'cancelled'));
      expect(now.job.data(PATH)).toMatchObject(CANCELLED);
      expect(await warns()).toBe(false);
    },
  );

  it('a draft that was sent since the backup stays as it is, and is not in the summary', async () => {
    const { clock } = await setUp();
    const [before, now] = [new World(clock), new World(clock)];
    before.job.put(PATH, fakeDraft('May'));
    const sent = fakeCampaign('May', 'finished', { counts: fakeCounts(1, { sent: 1 }) });
    now.job.put(PATH, sent);
    const summary = await restoreInto(now, before, clock);
    expect(summary.tallies.campaigns).toEqual({ add: 0, change: 0, same: 1 });
    expect([summary.drafts, summary.writes, now.saves]).toEqual([[], 0, 0]);
    expect(now.job.data(PATH)).toEqual(sent);
  });
});

const STORIES = 150;

it('EC-035 AC-2, AC-3, AC-7: the cloud job emails nobody who unsubscribed, and nobody twice', async () => {
  const seen = {
    ...{ lost: 0, stopped: 0, reached: 0, returning: 0, protecting: 0 },
    ...{ deleted: 0, byHand: 0, byOldAddress: 0 },
  };
  for (let story = 1; story <= STORIES; story++) {
    const result = await play(story);
    expect(result.wrong, `story ${story}`).toEqual([]);
    seen.lost += Number(result.isLost);
    seen.stopped += Number(result.isStopped);
    seen.protecting += Number(result.isProtecting);
    seen.reached += result.reached;
    seen.returning += result.returning;
    seen.deleted += result.deleted;
    seen.byHand += result.byHand;
    seen.byOldAddress += result.byOldAddress;
  }
  // The stories are worth something.
  for (const [name, times] of Object.entries(seen)) expect(times, name).toBeGreaterThan(20);
});

/** What a shop has besides customers, also what comes back in another form. */
const addOthers = (world: World) => {
  world.job.put('settings/sending', { dailyLimit: 300 });
  for (const [id, name] of Object.entries({ a: 'Loyal', b: 'LOYAL', c: 'loyal' })) {
    world.job.put(`groups/${id}`, { name });
  }
  world.job.put('campaigns/draft', fakeDraft('Draft'));
  world.job.put('campaigns/second', fakeCampaign('Second', 'paused'));
  world.confirm('third');
};
const planNow = async (now: World, backup: OpenedBackup, clock: FakeClock) =>
  (await planRestore({ backups: now, clock }, backup, always))!;
/** The link codes that two customers have, when the backup knows one of them. */
const countTwiceIn = (now: World, backup: OpenedBackup): number => {
  const known = new Set(backup.records.customers.map(({ path }) => path));
  const byCode = Map.groupBy(now.records('customers'), ({ data }) => data['linkCode']);
  return [...byCode.values()].filter(
    (some) => some.length > 1 && some.some(({ path }) => known.has(path)),
  ).length;
};
const restoreAll = async (now: World, backup: OpenedBackup, clock: FakeClock) => {
  const plan = await planNow(now, backup, clock);
  const result = await restore({ backups: now, clock, sha256 }, plan, always, () => {});
  expect(result).toEqual({ status: 'done' });
  return summarize(plan);
};
const makeStory = (story: number, turns: number) => {
  const random = randomOf(story * 104_729);
  let codes = 0;
  const codeOf = () => fakeCode(`other ${story} ${(codes += 1)}`);
  const clock = new FakeClock();
  const world = new World(clock);
  world.start(codeOf);
  const go = (more: number) => {
    for (let turn = more; turn > 0; turn--) world.step(random, codeOf);
  };
  go(turns);
  return { random, clock, world, go };
};

it('EC-035 AC-7: warns about lost data after each step, also while the cloud job works', async () => {
  let steps = 0;
  for (let story = 1; story <= 20; story++) {
    const { random, clock, world } = makeStory(story, 10);
    addOthers(world);
    const backup = await open(world, clock);
    const now = new World(clock);
    now.job.put('settings/sender', { senderId: ACCOUNT.id });
    let plan = await planNow(now, backup, clock);
    expect(summarize(plan)).toMatchObject({ current: 'empty', canPause: true });
    for (let turn = 0; summarize(plan).writes > 0; turn++) {
      expect(turn, `story ${story}`).toBeLessThan(60);
      let left = 1;
      now.before = () => {
        if (--left < 0) throw new Error('The connection is lost.');
      };
      await restore({ backups: now, clock, sha256 }, plan, always, () => {});
      // Somebody from the backup presses "Unsubscribe" in an old email.
      const links = now.records('unsubscribeLinks');
      const code = links[random(links.length)]!.path.split('/')[1]!;
      if (random(4) === 0 && !now.job.data(`unsubscribes/${code}`)) {
        now.job.put(`unsubscribes/${code}`, { at: clock.now(), applied: false });
      }
      if (random(2) === 0) now.run();
      clock.advanceMinutes(10);
      plan = await planNow(now, backup, clock);
      const { current, canPause, keptLimit } = summarize(plan);
      expect(current, `story ${story}, turn ${turn}`).not.toBe('newer');
      expect([canPause, keptLimit]).toEqual([true, undefined]);
      steps += 1;
    }
    expect(now.job.data('settings/sending')).toEqual({ dailyLimit: 300 });
    expect(now.emails).toEqual([]);
  }
  expect(steps).toBeGreaterThan(150);
});

it('EC-035: the number of customers who are there twice is the real one', async () => {
  const wrong: string[] = [];
  const seen = { changed: 0, lost: 0 };
  for (let story = 1; story <= 50; story++) {
    const { clock, world, go } = makeStory(story, 3);
    const backup = await open(world, clock);
    go(6);
    const check = async (name: 'changed' | 'lost', now: World, from: OpenedBackup) => {
      const { twice } = await restoreAll(now, from, clock);
      const again = summarize(await planNow(now, from, clock)).twice;
      const real = countTwiceIn(now, from);
      if (twice !== real || again !== real) {
        wrong.push(`${name} ${story}: first ${twice}, again ${again}, really ${real}`);
      }
      seen[name] += real;
    };
    await check('changed', world, backup);
    // A later backup has both addresses, and then everything is lost.
    await check('lost', new World(clock), await open(world, clock));
  }
  expect(Math.min(seen.changed, seen.lost)).toBeGreaterThan(10);
  expect(wrong).toEqual([]);
});
