import { beforeEach, describe, expect, it } from 'vitest';
import { FakeBackups } from '../../adapters/fakes/fake-backups.ts';
import { FakeClock } from '../../adapters/fakes/fake-clock.ts';
import {
  FAKE_DATE,
  fakeBackupFile,
  fakeCampaign,
  fakeCode,
  fakeCounts,
  fakeCustomer,
  fakeDraft,
  fakeId,
  fakePicture,
  fakeRecipient,
  fakeTemplate,
  hashOf,
  putCustomer,
} from '../../adapters/fakes/fake-records.ts';
import { planRestore } from './plan-restore.ts';
import { openBackup } from './read-backup.ts';
import { summarize } from './restore-summary.ts';
import { restore } from './restore.ts';

type Fields = Record<string, unknown>;
const sha256 = (text: string) => Promise.resolve(hashOf(text));
const clock = new FakeClock();
const always = () => true;
const owner = (at = FAKE_DATE) => ({ unsubscribedAt: at, unsubscribedVia: 'owner' });
const byLink = (at = FAKE_DATE) => ({ unsubscribedAt: at, unsubscribedVia: 'link' });
const LATER = new Date('2026-01-04T10:00:00.000Z');

/** The database that the backup is made of, and the one that it is restored into. */
let before: FakeBackups;
let now: FakeBackups;
beforeEach(() => {
  before = new FakeBackups();
  now = new FakeBackups();
});

/** Makes a copy, as if the backup was made at this moment. */
const copy = (from: FakeBackups, to: FakeBackups) => {
  for (const [path, data] of from.records) to.records.set(path, structuredClone(data));
};
const open = async (from = before) => {
  const file = new Blob([await fakeBackupFile(from)]);
  const opened = await openBackup(file, sha256);
  if (opened.status !== 'opened') throw new Error(`The file is "${opened.status}".`);
  return opened.backup;
};
const plan = async (backup = open()) => {
  const planned = await planRestore({ backups: now, clock }, await backup, always);
  return planned!;
};
const run = async (planned = plan(), isWanted = always) => {
  const progress: number[] = [];
  const services = { backups: now, clock, sha256 };
  const result = await restore(services, await planned, isWanted, ({ finished }) =>
    progress.push(finished),
  );
  return { result, progress };
};
const at = (path: string) => now.records.get(path);
const block = (name: string) => at(`suppressions/${fakeId(name)}`);
const customer = (name: string) => at(`customers/${fakeId(name)}`);
const inside = (collection: string) =>
  [...now.records.keys()].filter((path) => path.startsWith(`${collection}/`));

/** One of everything. */
const fill = ({ records }: FakeBackups) => {
  putCustomer(records, 'ana', { groupIds: ['loyal'] });
  putCustomer(records, 'bea', { neutralGreeting: true });
  putCustomer(records, 'cleo');
  records.set('groups/loyal', { name: 'Loyal' });
  records.set(`groupNames/${hashOf('loyal')}`, { groupId: 'loyal' });
  records.set('templates/spring', fakeTemplate('Spring'));
  records.set('settings/business', {
    ...{ name: 'Sunny Shop', address: '1 Main Street', email: '', phone: '555' },
  });
  records.set('settings/sending', { dailyLimit: 250 });
  records.set(`suppressions/${fakeId('bea')}`, owner());
  records.set(`movedAddresses/${fakeId('old')}`, { linkCode: fakeCode('ana') });
  records.set(`unsubscribes/${fakeCode('cleo')}`, { at: FAKE_DATE, applied: false });
  records.set('campaigns/draft', fakeDraft('Draft', { createdBy: 'helper@example.com' }));
  const counts = fakeCounts(2, { sent: 1, failed: 1 });
  records.set('campaigns/done', fakeCampaign('Done', 'finished', { counts, finishedAt: LATER }));
  records.set(`campaigns/done/recipients/${fakeId('ana')}`, fakeRecipient('ana', 'sent'));
  records.set(
    `campaigns/done/recipients/${fakeId('bea')}`,
    fakeRecipient('bea', 'failed', { reason: 'refused-by-gmail', sendingAt: FAKE_DATE }),
  );
  records.set('campaigns/going', fakeCampaign('Going', 'running'));
  records.set(`campaigns/going/recipients/${fakeId('ana')}`, fakeRecipient('ana', 'waiting'));
  records.set(`campaigns/going/recipients/${fakeId('bea')}`, fakeRecipient('bea', 'sending'));
  // EC-046: pictures, and somebody who was deleted while the backup was made.
  records.set('templates/spring/pictures/1', fakePicture(1));
  records.set('templates/spring/pictures/2', fakePicture(2, { position: 'below' }));
  records.set('campaigns/done/pictures/1', fakePicture(3));
  putCustomer(records, 'dora');
  records.set(`campaigns/going/recipients/${fakeId('dora')}`, fakeRecipient('dora', 'waiting'));
  records.set(`erasures/${fakeCode('dora')}`, {
    ...{ customerId: fakeId('dora'), requestedAt: FAKE_DATE, done: true },
    ...{ after: 'campaigns/going', isListed: true, left: [] },
  });
};
const NOBODY = { email: '', firstName: '', lastName: '', isErased: true };
/** A request to erase her, as a restore saves it. */
const erasure = (name: string) => ({
  ...{ customerId: fakeId(name), done: false },
  requestedAt: now.time,
});
/** What fill() becomes after a restore into an empty database. */
const restored = (): Map<string, Fields> => {
  const source = new FakeBackups();
  fill(source);
  const { records } = source;
  records.delete(`unsubscribes/${fakeCode('cleo')}`);
  records.set(`suppressions/${fakeId('cleo')}`, byLink());
  records.set(
    'campaigns/going',
    fakeCampaign('Going', 'cancelled', { counts: fakeCounts(3, { uncertain: 1 }) }),
  );
  records.delete(`customers/${fakeId('dora')}`);
  records.set(`erasures/${fakeCode('dora')}`, erasure('dora'));
  records.set(
    `campaigns/going/recipients/${fakeId('dora')}`,
    fakeRecipient('dora', 'cancelled', NOBODY),
  );
  records.set(`campaigns/going/recipients/${fakeId('ana')}`, fakeRecipient('ana', 'cancelled'));
  records.set(
    `campaigns/going/recipients/${fakeId('bea')}`,
    fakeRecipient('bea', 'uncertain', { reason: 'run-stopped' }),
  );
  return records;
};
const sorted = (records: Map<string, Fields>) =>
  Object.fromEntries([...records].sort(([a], [b]) => (a < b ? -1 : 1)));

describe('EC-035 AC-1: into an empty database', () => {
  it('everything is as before, with an entry for the name of each group', async () => {
    fill(before);
    const { result, progress } = await run();
    expect(result).toEqual({ status: 'done', business: at('settings/business') });
    expect(sorted(now.records)).toEqual(sorted(restored()));
    // 4 links, 1 move, 2 blocks, 1 request to erase, 2 settings, 1 group with its name, 3 customers,
    // 1 template with 2 pictures, and 3 campaigns with 5 recipients and 1 picture.
    expect(progress.at(-1)).toBe(4 + 1 + 2 + 1 + 2 + 2 + 3 + 3 + 9);
    expect(summarize(await plan()).writes).toBe(0);
  });

  it('saves the links before the moves, and the blocks before the customers', async () => {
    fill(before);
    await run();
    const kinds = now.saved.map((paths) => paths.at(-1)!.split('/')[0]);
    expect(kinds).toEqual([
      ...['unsubscribeLinks', 'movedAddresses', 'suppressions', 'erasures', 'settings', 'groups'],
      ...['customers', 'templates', 'campaigns', 'campaigns', 'campaigns', 'campaigns'],
      ...['campaigns', 'campaigns'],
    ]);
    const campaigns = now.saved.slice(-6).map((paths) => paths.at(-1));
    expect(campaigns.filter((path) => path?.split('/').length === 2)).toHaveLength(3);
    for (const id of ['done', 'going']) {
      const own = now.saved.flat().filter((path) => path.startsWith(`campaigns/${id}`));
      expect(own.at(-1)).toBe(`campaigns/${id}`);
    }
  });

  it('EC-046 AC-6: never touches the accounts, the approved people and the state of the job', async () => {
    fill(before);
    before.records.set('settings/sender', { senderId: 'old' });
    before.records.set('senders/old', { email: 'old@example.com' });
    const kept: Record<string, Fields> = {
      'worker/state': { sentAt: [] },
      'settings/sender': { senderId: 'one' },
      'senders/one': { email: 'shop@example.com' },
      'allowedUsers/owner@example.com': {},
    };
    for (const [path, data] of Object.entries(kept)) now.records.set(path, structuredClone(data));
    await run();
    const others = /^(worker|senders|allowedUsers|testEmails|unsubscribes)\/|sender$/;
    expect(now.saved.flat().filter((path) => others.test(path))).toEqual([]);
    const found = [...now.records].filter(([path]) => others.test(path));
    expect(Object.fromEntries(found)).toEqual(kept);
  });
});

describe('EC-035 AC-2, AC-3: blocks', () => {
  it('AC-2: whoever unsubscribed or bounced after the backup stays blocked', async () => {
    fill(before);
    copy(before, now);
    now.records.set(`suppressions/${fakeId('ana')}`, owner(LATER));
    now.records.set(`suppressions/${fakeId('cleo')}`, { bouncedAt: LATER });
    await run();
    expect(block('ana')).toEqual(owner(LATER));
    expect(block('cleo')).toEqual({ ...byLink(), bouncedAt: LATER });
  });

  it('AC-3: whoever is unsubscribed only in the backup is blocked with that date', async () => {
    fill(before);
    putCustomer(now.records, 'bea', { linkCode: fakeCode('new bea') });
    await run();
    expect(block('bea')).toEqual(owner());
    // Her current link stays, and her old one works again.
    expect(customer('bea')).toMatchObject({ linkCode: fakeCode('new bea'), firstName: 'BEA' });
    expect(at(`unsubscribeLinks/${fakeCode('bea')}`)).toEqual({ customerIds: [fakeId('bea')] });
  });

  it('a customer whose address changed later is there twice, and blocked twice', async () => {
    putCustomer(before.records, 'ana');
    putCustomer(now.records, 'ann', { linkCode: fakeCode('ana') });
    now.records.set(`unsubscribeLinks/${fakeCode('ana')}`, {
      customerIds: [fakeId('ana'), fakeId('ann')],
    });
    now.records.set(`movedAddresses/${fakeId('ana')}`, { linkCode: fakeCode('ana') });
    now.records.set(`suppressions/${fakeId('ann')}`, owner(LATER));
    await run();
    expect([customer('ana')?.['linkCode'], customer('ann')?.['linkCode']]).toEqual([
      ...[fakeCode('ana'), fakeCode('ana')],
    ]);
    expect([block('ana'), block('ann')]).toEqual([owner(LATER), owner(LATER)]);
  });

  it('adds several addresses to a link one by one, as the rules allow', async () => {
    const link = `unsubscribeLinks/${fakeCode('ana')}`;
    putCustomer(before.records, 'ana');
    putCustomer(before.records, 'bea');
    before.records.set(link, { customerIds: ['ana', 'a2', 'a3'].map(fakeId) });
    now.records.set(link, { customerIds: ['ana', 'b2'].map(fakeId) });
    const planned = await plan();
    expect(summarize(planned).tallies.links).toEqual({ add: 1, change: 1, same: 0 });
    const sizes: number[] = [];
    now.after = () => sizes.push((at(link)!['customerIds'] as unknown[]).length);
    const { progress } = await run(Promise.resolve(planned));
    expect(sizes.slice(0, 2)).toEqual([3, 4]);
    expect(progress.at(-1)).toBe(summarize(planned).writes);
    expect(at(link)).toEqual({ customerIds: ['ana', 'b2', 'a2', 'a3'].map(fakeId) });
  });

  it('a request that was saved after the plan also blocks an address from the backup', async () => {
    putCustomer(before.records, 'ann', { linkCode: fakeCode('ana') });
    putCustomer(now.records, 'ana');
    const planned = await plan();
    now.records.set(`unsubscribes/${fakeCode('ana')}`, { at: LATER, applied: true });
    now.records.set(`suppressions/${fakeId('ana')}`, byLink(LATER));
    await run(Promise.resolve(planned));
    expect([block('ana'), block('ann')]).toEqual([byLink(LATER), byLink(LATER)]);
  });

  it('she gets another address right before her block is saved', async () => {
    putCustomer(before.records, 'ana');
    before.records.set(`suppressions/${fakeId('ana')}`, owner());
    putCustomer(now.records, 'ana');
    const planned = await plan();
    now.before = (step) => {
      if (step !== 'change') return;
      now.before = () => {};
      now.records.delete(`customers/${fakeId('ana')}`);
      putCustomer(now.records, 'ann', { linkCode: fakeCode('ana') });
      now.records.set(`movedAddresses/${fakeId('ana')}`, { linkCode: fakeCode('ana') });
    };
    await run(Promise.resolve(planned));
    expect([block('ana'), block('ann')]).toEqual([owner(), owner()]);
    // Nothing was changed at her old address, so she does not come back there.
    expect(customer('ana')).toBeUndefined();
  });

  it('two devices block her at the same moment', async () => {
    putCustomer(before.records, 'ana');
    before.records.set(`suppressions/${fakeId('ana')}`, { bouncedAt: FAKE_DATE });
    before.records.set(`suppressions/${fakeId('bea')}`, owner());
    const planned = await plan();
    now.before = (step) => {
      // The last thing that is read before the entries are saved.
      if (step !== 'page suppressions') return;
      now.before = () => {
        now.before = () => {};
        now.records.set(`suppressions/${fakeId('ana')}`, owner(LATER));
        now.records.set(`suppressions/${fakeId('bea')}`, {});
      };
    };
    await run(Promise.resolve(planned));
    expect(block('ana')).toEqual({ ...owner(LATER), bouncedAt: FAKE_DATE });
    // A damaged entry blocks her too, and nobody can know what it said.
    expect(block('bea')).toEqual({});
  });

  it('another device completes a link after the plan was made', async () => {
    const link = `unsubscribeLinks/${fakeCode('ana')}`;
    before.records.set(link, { customerIds: [fakeId('ana'), fakeId('ann')] });
    now.records.set(link, { customerIds: [fakeId('ana')] });
    const planned = await plan();
    now.records.set(link, { customerIds: [fakeId('ann'), fakeId('ana')] });
    expect((await run(Promise.resolve(planned))).result).toEqual({ status: 'done' });
    expect(now.saved).toEqual([]);
  });

  it('blocks a customer whose link is missing in the database', async () => {
    before.records.set(`suppressions/${fakeId('ana')}`, owner());
    now.records.set(`customers/${fakeId('ana')}`, fakeCustomer('ana'));
    expect((await run()).result).toEqual({ status: 'done' });
    expect(block('ana')).toEqual(owner());
  });

  it('a damaged request in the database counts from now', async () => {
    putCustomer(before.records, 'ana');
    now.records.set(`unsubscribes/${fakeCode('ana')}`, { applied: 'yes' });
    await run();
    expect(block('ana')).toEqual(byLink(clock.now()));
  });
});

describe('EC-035: what is there now', () => {
  it('names, groups, templates and details from the backup replace it', async () => {
    fill(before);
    copy(before, now);
    const { records } = now;
    putCustomer(records, 'ana', { firstName: 'Wrong', firstNameLower: 'wrong', groupIds: ['x'] });
    records.set('groups/loyal', { name: 'Best' });
    records.set(`groupNames/${hashOf('best')}`, { groupId: 'loyal' });
    records.delete(`groupNames/${hashOf('loyal')}`);
    records.set('templates/spring', fakeTemplate('Wrong', { updatedAt: LATER }));
    records.set('settings/business', { name: '', address: '', email: '', phone: '' });
    const { result } = await run();
    expect(customer('ana')).toEqual(fakeCustomer('ana', { groupIds: ['loyal', 'x'] }));
    expect(at('groups/loyal')).toEqual({ name: 'Loyal' });
    expect(inside('groupNames')).toEqual([`groupNames/${hashOf('loyal')}`]);
    expect(at('templates/spring')).toEqual(fakeTemplate('Spring'));
    expect(at('settings/business')).toMatchObject({ name: 'Sunny Shop' });
    expect(result.business).toMatchObject({ name: 'Sunny Shop' });
  });

  it('what is newer stays, and what is equal is not saved', async () => {
    fill(before);
    copy(before, now);
    putCustomer(now.records, 'new');
    now.records.set('templates/spring', fakeTemplate('Spring', { updatedAt: LATER }));
    now.records.set('templates/new', fakeTemplate('New'));
    const same = sorted(now.records);
    // The request that is still open blocks her now. Everything else is equal.
    same[`suppressions/${fakeId('cleo')}`] = byLink();
    const { result } = await run();
    expect(result).toEqual({ status: 'done' });
    expect(now.saved).toEqual([[`suppressions/${fakeId('cleo')}`]]);
    expect(sorted(now.records)).toEqual(sorted(new Map(Object.entries(same))));
  });

  it.each([
    ['lower now', 50, 50],
    ['higher now', 300, 250],
    ['not saved, so 100', undefined, 100],
    ['damaged, so at most 100', 'many', 100],
  ])('never raises the daily limit: %s', async (_name, current, expected) => {
    fill(before);
    putCustomer(now.records, 'ana');
    if (current) now.records.set('settings/sending', { dailyLimit: current });
    await run();
    expect(at('settings/sending')).toEqual({ dailyLimit: expected });
  });

  it('a limit that another device lowers meanwhile stays low', async () => {
    fill(before);
    const planned = await plan();
    now.records.set('settings/sending', { dailyLimit: 20 });
    await run(Promise.resolve(planned));
    expect(at('settings/sending')).toEqual({ dailyLimit: 20 });
  });

  it('what is deleted after the plan was made does not come back', async () => {
    fill(before);
    copy(before, now);
    putCustomer(now.records, 'ana', { firstName: 'Wrong' });
    now.records.set('templates/spring', fakeTemplate('Wrong'));
    now.records.set('groups/loyal', { name: 'Best' });
    const planned = await plan();
    const deleted = [`customers/${fakeId('ana')}`, 'templates/spring', 'groups/loyal'];
    for (const path of deleted) now.records.delete(path);
    await run(Promise.resolve(planned));
    expect(deleted.map(at)).toEqual([undefined, undefined, undefined]);
  });

  it('takes the newer one of two customers with the same address, and keeps both links', async () => {
    putCustomer(before.records, 'ana', { createdAt: LATER });
    putCustomer(before.records, 'ana2', { linkCode: fakeCode('older') });
    const backup = await open();
    // As when she was deleted and added again while the backup was made.
    const older = backup.records.customers.find(({ path }) => path.endsWith(fakeId('ana2')))!;
    older.path = `customers/${fakeId('ana')}`;
    older.data = fakeCustomer('ana', { linkCode: fakeCode('older'), firstName: 'Old' });
    await run(plan(Promise.resolve(backup)));
    expect(customer('ana')).toEqual(fakeCustomer('ana', { createdAt: LATER }));
    expect(at(`unsubscribeLinks/${fakeCode('older')}`)!['customerIds']).toContain(fakeId('ana'));
  });
});

it('EC-035 AC-7: after a stop at any group, each group has exactly one entry for its name', async () => {
  const names = ['Loyal', 'LOYAL', 'Best', 'best', 'Loyal (2)', 'Summer'];
  const put = ({ records }: FakeBackups, id: string, name: string) => {
    records.set(`groups/${id}`, { name });
    records.set(`groupNames/${hashOf(name.toLowerCase())}`, { groupId: id });
  };
  const fillFrom = (to: FakeBackups, ids: string[], first: number) => {
    const used = new Set<string>();
    ids.forEach((id, index) => {
      const name = names[(first + index * (1 + (first % 5))) % names.length]!;
      if (used.has(name.toLowerCase())) return;
      used.add(name.toLowerCase());
      put(to, id, name);
    });
  };
  let stops = 0;
  for (let from = 0; from < 30; from += 2) {
    for (let to = 0; to < 30; to += 3) {
      for (const isAnswerLost of [false, true]) {
        before = new FakeBackups();
        now = new FakeBackups();
        fillFrom(before, ['a', 'b', 'c'], from);
        fillFrom(now, ['b', 'c', 'x'], to);
        const existing = new Set(inside('groups'));
        const expectWhole = () => {
          const entries = inside('groups').map((path) => [
            `groupNames/${hashOf((at(path)!['name'] as string).toLowerCase())}`,
            { groupId: path.slice(7) },
          ]);
          const found = inside('groupNames').map((path) => [path, at(path)]);
          expect(Object.fromEntries(found)).toEqual(Object.fromEntries(entries));
          expect(found).toHaveLength(entries.length);
        };
        for (let turn = 0; ; turn++) {
          expect(turn).toBeLessThan(5);
          const planned = await plan();
          const { writes } = summarize(planned);
          if (writes === 0) break;
          const earlier = now.saved.length;
          // The first turns stop after one group, with or without an answer.
          now.after = () => {
            if (isAnswerLost && turn < 2) throw now.problem;
          };
          const isWanted = () => turn >= 2 || now.saved.length === earlier;
          const { result, progress } = await run(Promise.resolve(planned), isWanted);
          expectWhole();
          if (result.status === 'done') {
            expect(now.saved.slice(earlier).flat()).toHaveLength(writes);
            expect(progress.at(-1)).toBe(writes);
          } else stops += 1;
        }
        // Nothing that was here is gone, and everything of the backup is here.
        const all = new Set(inside('groups'));
        const wanted = [...before.records.keys()].filter((path) => path.startsWith('groups/'));
        for (const path of [...existing, ...wanted]) expect(all).toContain(path);
      }
    }
  }
  expect(stops).toBeGreaterThan(100);
});

describe('EC-035: groups with the same name', () => {
  const group = (records: FakeBackups['records'], id: string, name: string) => {
    records.set(`groups/${id}`, { name });
    records.set(`groupNames/${hashOf(name.toLowerCase())}`, { groupId: id });
  };
  const names = () =>
    Object.fromEntries(inside('groups').map((path) => [path.slice(7), at(path)!['name']]));

  it('comes back with a number, and stays like that', async () => {
    group(before.records, 'old', 'Loyal');
    group(now.records, 'new', 'LOYAL');
    expect(summarize(await plan()).renamedGroups).toEqual([
      { name: 'Loyal', newName: 'Loyal (2)' },
    ]);
    await run();
    expect(names()).toEqual({ new: 'LOYAL', old: 'Loyal (2)' });
    expect(at(`groupNames/${hashOf('loyal (2)')}`)).toEqual({ groupId: 'old' });
    const again = summarize(await plan());
    expect([again.writes, again.renamedGroups, again.keptGroups]).toEqual([0, [], ['Loyal (2)']]);
  });

  it('another device takes the name after the plan was made', async () => {
    group(before.records, 'a', 'A');
    group(before.records, 'b', 'B');
    group(now.records, 'b', 'Best');
    const planned = await plan();
    group(now.records, 'x', 'A');
    group(now.records, 'y', 'A (2)');
    group(now.records, 'z', 'B');
    await run(Promise.resolve(planned));
    expect(names()).toEqual({ a: 'A (3)', b: 'Best', x: 'A', y: 'A (2)', z: 'B' });
  });

  it('another device brings the group back after the plan was made', async () => {
    group(before.records, 'a', 'A');
    const planned = await plan();
    group(now.records, 'a', 'Best');
    await run(Promise.resolve(planned));
    expect(names()).toEqual({ a: 'Best' });
  });

  it('only other capitals need no new entry, and a missing entry is added', async () => {
    group(before.records, 'a', 'LOYAL');
    group(before.records, 'b', 'Summer');
    group(now.records, 'a', 'Loyal');
    now.records.set(`groupNames/${hashOf('summer')}`, { groupId: 'b' });
    await run();
    expect(names()).toEqual({ a: 'LOYAL', b: 'Summer' });
    expect(inside('groupNames')).toHaveLength(2);
    expect(now.saved).toEqual([['groups/a'], ['groups/b']]);
  });
});

describe('EC-035 AC-4, AC-5: campaigns', () => {
  it.each(['preparing', 'running', 'paused', 'cancelled'])(
    'AC-4: one that was "%s" and is missing comes back as cancelled',
    async (status) => {
      const { counts: _counts, ...draft } = fakeDraft('May');
      const preparing = { ...draft, status, attemptId: 'a'.repeat(32), progressAt: FAKE_DATE };
      before.records.set(
        'campaigns/may',
        status === 'preparing' ? preparing : fakeCampaign('May', status),
      );
      before.records.set(
        `campaigns/may/recipients/${fakeId('ana')}`,
        fakeRecipient('ana', 'waiting'),
      );
      await run();
      expect(at('campaigns/may')).toMatchObject({ status: 'cancelled', counts: fakeCounts(1) });
      expect(at(`campaigns/may/recipients/${fakeId('ana')}`)).toMatchObject({
        status: 'cancelled',
      });
    },
  );

  it('AC-5: one that still exists stays as it is, with its recipients', async () => {
    fill(before);
    const path = `campaigns/going/recipients/${fakeId('ana')}`;
    now.records.set('campaigns/going', fakeCampaign('Going', 'running', { name: 'Other' }));
    now.records.set(path, fakeRecipient('ana', 'sending'));
    const campaign = structuredClone(at('campaigns/going'));
    const recipient = structuredClone(at(path));
    await run();
    expect([at('campaigns/going'), at(path)]).toEqual([campaign, recipient]);
    expect(inside('campaigns/going')).toEqual([path]);
    expect(now.saved.flat().filter((one) => one.startsWith('campaigns/going'))).toEqual([]);
  });

  it('AC-5: one that another device brings back meanwhile is not touched any more', async () => {
    fill(before);
    const planned = await plan();
    now.records.set('campaigns/going', { status: 'running' });
    await run(Promise.resolve(planned));
    expect(at('campaigns/going')).toEqual({ status: 'running' });
    expect(inside('campaigns/going/recipients')).toEqual([]);
    expect(at('campaigns/done')).toBeDefined();
  });

  it('keeps the numbers of a campaign whose recipients did not fit', async () => {
    const counts = fakeCounts(9, { sent: 9 });
    before.records.set('campaigns/a', fakeCampaign('Old', 'finished', { counts }));
    expect(summarize(await plan()).withoutRecipients).toEqual(['Old']);
    await run();
    expect(at('campaigns/a')).toEqual(fakeCampaign('Old', 'finished', { counts }));
  });

  it('saves many recipients in steps, and later only those that are missing', async () => {
    before.records.set('campaigns/a', fakeCampaign('May', 'running'));
    for (let index = 0; index < 401; index++) {
      const name = `c${index}`;
      before.records.set(
        `campaigns/a/recipients/${fakeId(name)}`,
        fakeRecipient(name, index === 0 ? 'sent' : 'waiting'),
      );
    }
    const backup = await open();
    now.after = () => {
      throw now.problem;
    };
    expect((await run(plan(Promise.resolve(backup)))).result.status).toBe('failed');
    now.after = () => {};
    const planned = await plan(Promise.resolve(backup));
    expect(summarize(planned).tallies.recipients).toEqual({ add: 1, change: 0, same: 400 });
    expect(summarize(planned).writes).toBe(2);
    await run(Promise.resolve(planned));
    expect(now.saved.map(({ length }) => length)).toEqual([400, 1, 1]);
    expect(at('campaigns/a')).toMatchObject({ counts: fakeCounts(401, { sent: 1 }) });
  });
});

describe('EC-035 AC-7: a restore that stops', () => {
  /** Nobody may be reachable whom one of the sides blocks, and nothing may be sent again. */
  const expectSafe = () => {
    for (const name of ['bea', 'cleo']) {
      if (customer(name)) expect(block(name)).toBeDefined();
    }
    for (const [path, data] of now.records) {
      if (path.startsWith('campaigns/')) {
        expect(['running', 'paused', 'waiting', 'sending']).not.toContain(data['status']);
      }
    }
    if (at('campaigns/going')) expect(inside('campaigns/going/recipients')).toHaveLength(3);
    // EC-046: a template never has a part of its pictures, and nobody who was deleted is named.
    if (at('templates/spring')) expect(inside('templates/spring/pictures')).toHaveLength(2);
    if (at('campaigns/done')) expect(at('campaigns/done/pictures/1')).toEqual(fakePicture(3));
    expect(JSON.stringify([...now.records])).not.toContain('dora');
  };

  it.each([
    ['before it was saved', 'before'],
    ['after only the answer was lost', 'after'],
  ] as const)('at any step, %s: the same file adds the rest', async (_name, moment) => {
    fill(before);
    const backup = await open();
    const again = () => plan(Promise.resolve(backup));
    await run(again());
    const steps = now.saved.length;
    expect(steps).toBe(14);
    const whole = sorted(restored());
    for (let stop = 1; stop <= steps; stop++) {
      now = new FakeBackups();
      const planned = await again();
      let left = stop;
      const count = () => {
        expectSafe();
        if (--left === 0) throw now.problem;
      };
      if (moment === 'after') now.after = (paths) => void (paths.length > 0 && count());
      else now.before = (step) => void (step === 'change' && count());
      const { result } = await run(Promise.resolve(planned));
      expect(result).toMatchObject({ status: 'failed', error: now.problem });
      expectSafe();
      now.after = () => {};
      now.before = () => {};
      expect((await run(again())).result.status).toBe('done');
      expect(sorted(now.records)).toEqual(whole);
    }
  });

  it('fails when a read before the blocks fails', async () => {
    fill(before);
    const planned = await plan();
    now.before = (step) => {
      if (step.startsWith('page ')) throw now.problem;
    };
    expect((await run(Promise.resolve(planned))).result.status).toBe('failed');
    expect(inside('customers')).toEqual([]);
  });

  it('ends before the next step when nobody waits for it any more', async () => {
    fill(before);
    const planned = await plan();
    const { result } = await run(Promise.resolve(planned), () => now.saved.length < 4);
    expect(result).toEqual({ status: 'stopped', business: at('settings/business') });
    expect(inside('customers')).toEqual([]);
    const stopped = await planRestore({ backups: now, clock }, await open(), () => false);
    expect(stopped).toBeUndefined();
  });

  it('a plan fails with the cause when something cannot be read', async () => {
    fill(before);
    const backup = await open();
    now.stepsLeft = 5;
    await expect(plan(Promise.resolve(backup))).rejects.toBe(now.problem);
    expect(now.saved).toEqual([]);
  });
});

it('EC-035: reads more than one page, also of customers with the same link code', async () => {
  const code = fakeCode('ana');
  for (let index = 0; index < 501; index++) {
    putCustomer(before.records, `c${index}`, { linkCode: code });
  }
  const backup = await open();
  expect(backup.records.customers).toHaveLength(501);
  copy(before, now);
  expect(summarize(await plan(Promise.resolve(backup))).tallies.customers.same).toBe(501);
  expect(now.pages.filter(({ collection }) => collection === 'customers')).toEqual([
    { collection: 'customers', size: 500 },
    { collection: 'customers', size: 1 },
  ]);
});

describe('EC-035: random stories', () => {
  /** Always the same numbers for the same story. */
  const randomOf = (seed: number) => {
    let state = seed;
    return (below: number) => {
      state = (state * 48_271) % 2_147_483_647;
      return state % below;
    };
  };
  const PEOPLE = ['p0', 'p1', 'p2'];
  const ADDRESSES = ['a0', 'a1', 'a2', 'a3', 'a4'];

  /** One database, changed in the way of the app. */
  class World {
    readonly backups = new FakeBackups();
    /** Where each person is a customer. */
    readonly people = new Map<string, { address: string; code: string }>();
    readonly unsubscribed = new Set<string>();

    clone(): World {
      const other = new World();
      copy(this.backups, other.backups);
      for (const [name, one] of this.people) other.people.set(name, { ...one });
      for (const name of this.unsubscribed) other.unsubscribed.add(name);
      return other;
    }

    #idsOf = (code: string) =>
      this.backups.records.get(`unsubscribeLinks/${code}`)!['customerIds'] as string[];
    #block(ids: string[], reason: Fields) {
      for (const id of ids) {
        const path = `suppressions/${id}`;
        if (!this.backups.records.has(path)) this.backups.records.set(path, reason);
      }
    }

    /** Both sides know everybody, because nothing connects two customers that were added apart. */
    start(codeOf: () => string) {
      PEOPLE.forEach((name, index) => {
        const [address, code] = [ADDRESSES[index]!, codeOf()];
        this.people.set(name, { address, code });
        putCustomer(this.backups.records, address, { linkCode: code });
      });
    }

    step(random: (below: number) => number, codeOf: () => string) {
      const { records } = this.backups;
      const name = PEOPLE[random(PEOPLE.length)]!;
      const one = this.people.get(name)!;
      const address = ADDRESSES[random(ADDRESSES.length)]!;
      const isFree = !records.has(`customers/${fakeId(address)}`);
      const action = random(5);
      const from = fakeId(one.address);
      if (action <= 1 && isFree) {
        const block = records.get(`suppressions/${from}`);
        records.delete(`customers/${from}`);
        putCustomer(records, address, { linkCode: one.code });
        records.set(`movedAddresses/${from}`, { linkCode: one.code });
        if (block) this.#block([fakeId(address)], block);
        one.address = address;
      } else if (action === 2) {
        this.#block([from, ...this.#idsOf(one.code)], owner());
        this.unsubscribed.add(name);
      } else if (action === 3) {
        const applied = random(2) === 0;
        records.set(`unsubscribes/${one.code}`, { at: FAKE_DATE, applied });
        if (applied) this.#block(this.#idsOf(one.code), byLink());
        this.unsubscribed.add(name);
      } else if (action === 4) {
        // Deleted, and added again with a new code.
        const code = codeOf();
        putCustomer(records, one.address, { linkCode: code });
        one.code = code;
      }
    }
  }

  it('whoever unsubscribed on one side is reachable at none of her addresses', async () => {
    let blocked = 0;
    let added = 0;
    for (let story = 1; story <= 300; story++) {
      const random = randomOf(story * 7_919);
      let codes = 0;
      const codeOf = () => fakeCode(`${story} ${(codes += 1)}`);
      const common = new World();
      common.start(codeOf);
      for (let step = 0; step < 6; step++) common.step(random, codeOf);
      // Both sides go on alone, as when an old backup was restored before.
      const [old, current] = [common.clone(), common.clone()];
      for (let step = random(5); step > 0; step--) old.step(random, codeOf);
      for (let step = random(5); step > 0; step--) current.step(random, codeOf);
      const backup = await open(old.backups);
      now = current.backups;
      const known = new Set(inside('customers'));

      const stopAt = random(9);
      now.after = () => {
        if (now.saved.length === stopAt) throw now.problem;
      };
      await run(plan(Promise.resolve(backup)));
      now.after = () => {};
      await run(plan(Promise.resolve(backup)));

      for (const name of [...old.unsubscribed, ...current.unsubscribed]) {
        for (const side of [old, current]) {
          const { address } = side.people.get(name)!;
          expect(block(address), `story ${story}: ${name} at ${address}`).toBeDefined();
          blocked += 1;
        }
      }
      added += inside('customers').filter((path) => !known.has(path)).length;
      const { links, moved, blocks, customers } = await plan(Promise.resolve(backup));
      const left = { links: [...links], moved, blocks: [...blocks], customers };
      expect(left, `story ${story}`).toEqual({ links: [], moved: [], blocks: [], customers: [] });
    }
    // The stories are worth something.
    expect(blocked).toBeGreaterThan(100);
    expect(added).toBeGreaterThan(30);
  });
});
