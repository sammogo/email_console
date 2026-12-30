/** EC-046: a restore never brings back a customer who was deleted on purpose. */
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
  fakeId,
  fakeRecipient,
  hashOf,
  putCustomer,
} from '../../adapters/fakes/fake-records.ts';
import { planRestore } from './plan-restore.ts';
import { openBackup, type OpenedBackup } from './read-backup.ts';
import { summarize } from './restore-summary.ts';
import { restore } from './restore.ts';

const sha256 = (text: string) => Promise.resolve(hashOf(text));
const clock = new FakeClock();
const always = () => true;
const NOBODY = { email: '', firstName: '', lastName: '', isErased: true };
const unsubscribed = { unsubscribedAt: FAKE_DATE, unsubscribedVia: 'owner' };

let before: FakeBackups;
let now: FakeBackups;
beforeEach(() => {
  before = new FakeBackups();
  now = new FakeBackups();
});

const open = async (): Promise<OpenedBackup> => {
  const opened = await openBackup(new Blob([await fakeBackupFile(before)]), sha256);
  if (opened.status !== 'opened') throw new Error(opened.status);
  return opened.backup;
};
const plan = async (backup?: OpenedBackup) =>
  (await planRestore({ backups: now, clock }, backup ?? (await open()), always))!;
/** Restores everything, and returns what the owner saw before it. */
const run = async (planned = plan()) => {
  const ready = await planned;
  const result = await restore({ backups: now, clock, sha256 }, ready, always, () => {});
  expect(result).toEqual({ status: 'done' });
  return summarize(ready);
};
const at = (path: string) => now.records.get(path);
const customer = (name: string) => at(`customers/${fakeId(name)}`);
const request = (name: string, done = false, address = name) => ({
  ...{ customerId: fakeId(address), requestedAt: FAKE_DATE, done },
});
/** Deletes her as the panel does. */
const remove = ({ records }: FakeBackups, name: string, done = false) => {
  records.delete(`customers/${fakeId(name)}`);
  records.set(`erasures/${fakeCode(name)}`, request(name, done));
};
const recipientAt = (name: string) => `campaigns/may/recipients/${fakeId(name)}`;
const putCampaign = (names: string[], status = 'sent') => {
  const counts = fakeCounts(names.length, status === 'sent' ? { sent: names.length } : {});
  before.records.set('campaigns/may', fakeCampaign('May', 'running', { counts }));
  for (const name of names) before.records.set(recipientAt(name), fakeRecipient(name, status));
};
/** Does something once, right before the step in which `isNext` is true. */
const beforeStep = (isNext: () => boolean, work: () => void) => {
  now.before = (step) => {
    if (step !== 'change' || !isNext()) return;
    now.before = () => {};
    work();
  };
};

describe('AC-1: a deleted customer', () => {
  beforeEach(() => {
    putCustomer(before.records, 'ana');
    putCustomer(before.records, 'bea');
  });

  it.each([false, true])('does not come back, with "done" that is %s', async (done) => {
    putCustomer(now.records, 'ana');
    putCustomer(now.records, 'bea');
    remove(now, 'ana', done);
    const { leftOut, writes, tallies } = await run();
    expect([customer('ana'), customer('bea')]).toEqual([undefined, fakeCustomer('bea')]);
    expect([leftOut, writes]).toEqual([1, 0]);
    expect(tallies.customers).toEqual({ add: 0, change: 0, same: 1 });
    expect(at(`erasures/${fakeCode('ana')}`)).toEqual(request('ana', done));
  });

  it('does not come back when only the backup knows it, and the request is saved again', async () => {
    // She was deleted while the backup was made.
    before.records.set(`erasures/${fakeCode('ana')}`, request('ana', true));
    const { leftOut } = await run();
    expect([leftOut, customer('ana')]).toEqual([1, undefined]);
    const saved = { customerId: fakeId('ana'), requestedAt: now.time, done: false };
    expect(at(`erasures/${fakeCode('ana')}`)).toEqual(saved);
    expect(await run()).toMatchObject({ writes: 0, leftOut: 1 });
  });

  it('stays away from an older backup too, after everything was lost', async () => {
    const older = await open();
    remove(before, 'ana', true);
    await run();
    const { leftOut, writes } = await run(plan(older));
    expect([leftOut, writes, customer('ana')]).toEqual([1, 0, undefined]);
  });

  it('keeps all her blocks, because she can be added again by hand', async () => {
    before.records.set(`suppressions/${fakeId('ana')}`, unsubscribed);
    before.records.set(`unsubscribes/${fakeCode('bea')}`, { at: FAKE_DATE, applied: false });
    for (const name of ['ana', 'bea']) {
      now.records.set(`erasures/${fakeCode(name)}`, request(name, true));
    }
    const { leftOut } = await run();
    expect(leftOut).toBe(2);
    expect(at(`suppressions/${fakeId('ana')}`)).toEqual(unsubscribed);
    expect(at(`suppressions/${fakeId('bea')}`)).toEqual({
      ...{ unsubscribedAt: FAKE_DATE, unsubscribedVia: 'link' },
    });
    expect(at(`unsubscribeLinks/${fakeCode('ana')}`)).toEqual({ customerIds: [fakeId('ana')] });
  });

  it('does not come back when she is deleted right before the customers are saved', async () => {
    putCustomer(now.records, 'ann', { linkCode: fakeCode('ana') });
    beforeStep(
      () => at(`unsubscribeLinks/${fakeCode('bea')}`) !== undefined,
      () => {
        now.records.delete(`customers/${fakeId('ann')}`);
        now.records.set(`erasures/${fakeCode('ana')}`, request('ana', false, 'ann'));
      },
    );
    await run();
    expect([customer('ana'), customer('ann')]).toEqual([undefined, undefined]);
    expect(customer('bea')).toEqual(fakeCustomer('bea'));
  });
});

describe('AC-2: her entry in a campaign that comes back', () => {
  it('has no name or address, also under an earlier address, and the totals are the same', async () => {
    for (const name of ['ana', 'bea']) putCustomer(before.records, name);
    putCampaign(['ana', 'bea', 'old', 'cleo']);
    const old = { linkCode: fakeCode('ana'), neutralGreeting: true };
    before.records.set(recipientAt('old'), fakeRecipient('old', 'failed', old));
    before.records.set(recipientAt('cleo'), fakeRecipient('cleo', 'waiting'));
    const counts = fakeCounts(4, { sent: 2, failed: 1 });
    before.records.set('campaigns/may', fakeCampaign('May', 'running', { counts }));
    now.records.set(`erasures/${fakeCode('ana')}`, request('ana', true));
    now.records.set(`erasures/${fakeCode('cleo')}`, request('cleo', true));
    await run();
    expect(at(recipientAt('ana'))).toStrictEqual(fakeRecipient('ana', 'sent', NOBODY));
    expect(at(recipientAt('old'))).toStrictEqual(
      fakeRecipient('old', 'failed', { ...old, ...NOBODY }),
    );
    expect(at(recipientAt('cleo'))).toStrictEqual(fakeRecipient('cleo', 'cancelled', NOBODY));
    expect(at(recipientAt('bea'))).toStrictEqual(fakeRecipient('bea', 'sent'));
    expect(at('campaigns/may')).toMatchObject({ status: 'cancelled', counts });
  });

  it.each([
    ['the first recipients', () => true],
    ['the campaign itself', () => at(recipientAt('ana')) !== undefined],
  ])('is erased when she is deleted right before the step with %s', async (_name, isNext) => {
    putCampaign(['ana', 'bea']);
    beforeStep(isNext, () => {
      now.records.set(`erasures/${fakeCode('ana')}`, request('ana'));
    });
    await run();
    expect(at(recipientAt('ana'))).toEqual(fakeRecipient('ana', 'sent', NOBODY));
    expect(at(recipientAt('bea'))).toEqual(fakeRecipient('bea', 'sent'));
    expect(at('campaigns/may')).toMatchObject({ counts: fakeCounts(2, { sent: 2 }) });
    expect(now.saved.at(-1)).toEqual(['campaigns/may']);
  });

  it('is erased when an earlier restore saved her name before it stopped', async () => {
    putCampaign(['ana', 'bea']);
    now.records.set(recipientAt('ana'), fakeRecipient('ana', 'sent'));
    now.records.set(recipientAt('bea'), fakeRecipient('bea', 'sent'));
    remove(now, 'ana');
    const planned = await plan();
    expect(summarize(planned).tallies.recipients).toEqual({ add: 0, change: 1, same: 1 });
    // Bea is deleted after the plan was made, and her entry is not a part of it.
    remove(now, 'bea');
    await run(Promise.resolve(planned));
    for (const name of ['ana', 'bea']) {
      expect(at(recipientAt(name))).toEqual(fakeRecipient(name, 'sent', NOBODY));
    }
  });

  it('erases many at the last moment in steps that Firestore accepts', async () => {
    const names = Array.from({ length: 401 }, (_, index) => `c${index}`);
    putCampaign(names);
    beforeStep(
      () => now.saved.length === 2,
      () => {
        for (const name of names) now.records.set(`erasures/${fakeCode(name)}`, request(name));
      },
    );
    await run();
    expect(now.saved.map(({ length }) => length)).toEqual([400, 1, 400, 1, 1]);
    expect(names.filter((name) => at(recipientAt(name))!['isErased'] !== true)).toEqual([]);
  });

  it('changes nothing in a campaign that another device brings back at the last moment', async () => {
    putCampaign(['ana']);
    beforeStep(
      () => at(recipientAt('ana')) !== undefined,
      () => void now.records.set('campaigns/may', { status: 'cancelled' }),
    );
    await run();
    expect(at('campaigns/may')).toEqual({ status: 'cancelled' });
    expect(now.saved).toHaveLength(1);
  });
});

describe('AC-3: somebody who was deleted and added again', () => {
  const again = { linkCode: fakeCode('new ana'), firstName: 'Ann', firstNameLower: 'ann' };

  it('keeps her current record, and is not in the number of those who are left out', async () => {
    putCustomer(before.records, 'ana', { groupIds: ['loyal'] });
    putCampaign(['ana']);
    remove(now, 'ana', true);
    putCustomer(now.records, 'ana', again);
    const { leftOut, tallies } = await run();
    expect(customer('ana')).toEqual(fakeCustomer('ana', again));
    expect([leftOut, tallies.customers]).toEqual([0, { add: 0, change: 0, same: 0 }]);
    expect(at(recipientAt('ana'))).toMatchObject(NOBODY);
  });

  it('comes back once when both are in the backup, and only her old entries are erased', async () => {
    putCustomer(before.records, 'ana', again);
    putCustomer(before.records, 'other');
    before.records.set(`erasures/${fakeCode('ana')}`, request('ana'));
    before.records.set(`unsubscribeLinks/${fakeCode('ana')}`, { customerIds: [fakeId('ana')] });
    putCampaign(['ana', 'bea']);
    const { linkCode } = again;
    before.records.set(recipientAt('bea'), fakeRecipient('bea', 'sent', { linkCode }));
    const backup = await open();
    // Her old record was read before she was deleted.
    backup.records.customers.push({
      ...{ path: `customers/${fakeId('ana')}` },
      data: fakeCustomer('ana', { createdAt: new Date(FAKE_DATE.getTime() + 1) }),
    });
    expect((await run(plan(backup))).leftOut).toBe(0);
    expect(customer('ana')).toEqual(fakeCustomer('ana', again));
    expect(at(recipientAt('ana'))).toMatchObject(NOBODY);
    expect(at(recipientAt('bea'))).toEqual(fakeRecipient('bea', 'sent', { linkCode }));
    // The request is for her old code only.
    expect(at(`erasures/${fakeCode('ana')}`)).toMatchObject({ done: false });
    expect(at(`erasures/${again.linkCode}`)).toBeUndefined();
  });

  it('is not changed when it happens after the plan was made', async () => {
    putCustomer(before.records, 'ana');
    putCustomer(now.records, 'ana', { lastName: 'Other' });
    const planned = await plan();
    remove(now, 'ana');
    putCustomer(now.records, 'ana', again);
    await run(Promise.resolve(planned));
    expect(customer('ana')).toEqual(fakeCustomer('ana', again));
  });
});

describe('somebody who had another link code when she was deleted', () => {
  // Everything was lost, the owner added her customers again, and then she deleted Ana. Adding gives
  // a new link code, so the request does not have the code that the backup knows.
  const lose = () => {
    putCustomer(before.records, 'ana');
    putCustomer(before.records, 'bea');
    putCampaign(['ana', 'bea']);
    for (const name of ['ana', 'bea']) {
      putCustomer(now.records, name, { linkCode: fakeCode(`new ${name}`) });
    }
  };
  const removeAna = () => {
    now.records.delete(`customers/${fakeId('ana')}`);
    now.records.set(`erasures/${fakeCode('new ana')}`, request('ana', true));
  };

  it('AC-1: does not come back', async () => {
    lose();
    removeAna();
    const { leftOut } = await run();
    expect(customer('ana')).toBeUndefined();
    expect(leftOut).toBe(1);
    expect(customer('bea')).toBeDefined();
  });

  it('AC-1: does not come back when the same backup is restored a second time', async () => {
    lose();
    await run();
    removeAna();
    await run();
    expect(customer('ana')).toBeUndefined();
  });

  it('AC-2: has no name in a campaign that comes back', async () => {
    lose();
    removeAna();
    await run();
    expect(at(recipientAt('ana'))).toEqual(fakeRecipient('ana', 'sent', NOBODY));
    expect(at(recipientAt('bea'))).toEqual(fakeRecipient('bea', 'sent'));
  });

  it('is not mixed up with somebody who was added again before the backup', async () => {
    putCustomer(before.records, 'ana', { linkCode: fakeCode('new ana') });
    before.records.set(`erasures/${fakeCode('ana')}`, request('ana', true));
    before.records.set(`unsubscribeLinks/${fakeCode('ana')}`, { customerIds: [fakeId('ana')] });
    const { leftOut } = await run();
    expect(customer('ana')).toEqual(fakeCustomer('ana', { linkCode: fakeCode('new ana') }));
    expect(leftOut).toBe(0);
  });
});

describe('a request whose link code the backup does not know', () => {
  const removeWith = (code: string, address: string, ...earlier: string[]) => {
    now.records.delete(`customers/${fakeId(address)}`);
    const customerIds = [...earlier, address].map(fakeId);
    now.records.set(`unsubscribeLinks/${fakeCode(code)}`, { customerIds });
    now.records.set(`erasures/${fakeCode(code)}`, request(address));
  };
  const erasures = () => [...now.records.keys()].filter((path) => path.startsWith('erasures/'));
  beforeEach(() => {
    putCustomer(before.records, 'ana');
    putCustomer(before.records, 'bea');
  });

  it('AC-1, AC-2: also counts when her address changed before she was deleted', async () => {
    putCampaign(['ana', 'bea']);
    removeWith('new', 'ann', 'ana');
    const { leftOut, tallies } = await run();
    expect([leftOut, customer('ana')]).toEqual([1, undefined]);
    expect(tallies.customers).toEqual({ add: 1, change: 0, same: 0 });
    expect(at(recipientAt('ana'))).toEqual(fakeRecipient('ana', 'sent', NOBODY));
    expect(at(recipientAt('bea'))).toEqual(fakeRecipient('bea', 'sent'));
    // The request that is there is enough.
    expect(erasures()).toEqual([`erasures/${fakeCode('new')}`]);
    expect(await run()).toMatchObject({ writes: 0, leftOut: 1 });
  });

  it('AC-1, AC-2: also counts when she was added again with an address from before the backup', async () => {
    // Ana had moved from "old". Everything was lost, and the owner imported an older list.
    const { linkCode } = fakeCustomer('ana');
    const customerIds = ['old', 'ana'].map(fakeId);
    before.records.set(`unsubscribeLinks/${fakeCode('ana')}`, { customerIds });
    before.records.set(`movedAddresses/${fakeId('old')}`, { linkCode });
    putCampaign(['ana', 'bea']);
    removeWith('new', 'old');
    const { leftOut } = await run();
    expect([leftOut, customer('ana')]).toEqual([1, undefined]);
    expect(at(recipientAt('ana'))).toEqual(fakeRecipient('ana', 'sent', NOBODY));
    expect(customer('bea')).toEqual(fakeCustomer('bea'));
  });

  it.each([
    ['the customers', () => at(`unsubscribeLinks/${fakeCode('bea')}`) !== undefined],
    ['the first recipients', () => customer('bea') !== undefined],
    ['the campaign itself', () => at(recipientAt('bea')) !== undefined],
  ])('saves nothing old when Firestore repeats the step with %s', async (_name, isNext) => {
    putCampaign(['ana', 'bea']);
    const change = now.change.bind(now);
    let isRepeated = false;
    now.change = async (work) => {
      if (!isRepeated && isNext()) {
        isRepeated = true;
        // The first try is refused, because she was deleted before it could be saved.
        const nothing = () => {};
        const read = (path: string) => Promise.resolve(at(path));
        await work({ read, save: nothing, saveWithTime: nothing, remove: nothing });
        removeWith('new', 'ana');
      }
      return change(work);
    };
    if (_name !== 'the customers') putCustomer(now.records, 'ana', { linkCode: fakeCode('new') });
    await run();
    expect(isRepeated).toBe(true);
    expect([customer('ana'), customer('bea')]).toEqual([undefined, fakeCustomer('bea')]);
    expect(at(recipientAt('ana'))).toEqual(fakeRecipient('ana', 'sent', NOBODY));
    expect(at(recipientAt('bea'))).toEqual(fakeRecipient('bea', 'sent'));
  });

  it('AC-2: also erases her under an address that she had before the backup', async () => {
    putCampaign(['old', 'ana']);
    const { linkCode } = fakeCustomer('ana');
    before.records.set(recipientAt('old'), fakeRecipient('old', 'sent', { linkCode }));
    removeWith('new', 'ana');
    await run();
    expect(at(recipientAt('old'))).toMatchObject(NOBODY);
    expect(at(recipientAt('ana'))).toMatchObject(NOBODY);
  });

  it('works without a link', async () => {
    now.records.set(`erasures/${fakeCode('new')}`, request('ana'));
    expect((await run()).leftOut).toBe(1);
    expect(customer('ana')).toBeUndefined();
  });

  it('AC-3: keeps the current record of somebody who was added again after it', async () => {
    putCampaign(['ana']);
    removeWith('new', 'ana');
    const again = { linkCode: fakeCode('newest'), firstName: 'Ann', firstNameLower: 'ann' };
    putCustomer(now.records, 'ana', again);
    expect((await run()).leftOut).toBe(0);
    expect(customer('ana')).toEqual(fakeCustomer('ana', again));
    expect(at(recipientAt('ana'))).toMatchObject(NOBODY);
  });

  it('is about somebody else when the customer in the backup only moved away since', async () => {
    // Ana moved to another address. Then somebody new got her old one, and was deleted.
    putCampaign(['ana']);
    putCustomer(now.records, 'ann', { linkCode: fakeCode('ana') });
    removeWith('new', 'ana');
    expect((await run()).leftOut).toBe(0);
    expect(customer('ann')).toBeDefined();
    expect(at(recipientAt('ana'))).toEqual(fakeRecipient('ana', 'sent'));
  });

  it('is compared by code when the backup knows it, because an address can change hands', async () => {
    // Before the backup, Cleo moved away from the address that Ana has now.
    const customerIds = ['ana', 'cleo'].map(fakeId);
    putCustomer(before.records, 'cleo');
    before.records.set(`unsubscribeLinks/${fakeCode('cleo')}`, { customerIds });
    removeWith('cleo', 'cleo', 'ana');
    expect((await run()).leftOut).toBe(1);
    expect(customer('cleo')).toBeUndefined();
    expect(customer('ana')).toEqual(fakeCustomer('ana'));
  });

  describe('every combination of its addresses with those in the backup', () => {
    /** All addresses of the new code, with "x" as the one that is compared. */
    const NEW_CODES: Record<string, string[]> = {
      'the only address': ['x'],
      'the later address': ['other', 'x'],
      'an address that was corrected': ['x', 'other'],
    };
    /** The addresses of each customer in the backup. The last one is current. */
    const BACKUPS: Record<string, Record<string, string[]>> = {
      'her current address': { ana: ['x'] },
      'her current address, after a move': { ana: ['first', 'x'] },
      'an earlier address': { ana: ['x', 'ana'] },
      'one between two others': { ana: ['first', 'x', 'ana'] },
      'an address that Cleo has now': { ana: ['x', 'ana'], cleo: ['x'] },
      'an address that Cleo has now, after a move': { ana: ['x', 'ana'], cleo: ['first', 'x'] },
      'an earlier address of both': { ana: ['x', 'ana'], cleo: ['x', 'cleo'] },
      'an address of nobody': { ana: ['ana'] },
    };
    type Case = [backup: string, here: string[], leftOut: string[]];
    const CASES: Case[] = [
      ['her current address', [], ['ana']],
      ['her current address', ['ana'], []],
      ['her current address, after a move', [], ['ana']],
      ['her current address, after a move', ['ana'], []],
      ['an earlier address', [], ['ana']],
      ['an earlier address', ['ana'], []],
      ['one between two others', [], ['ana']],
      ['one between two others', ['ana'], []],
      ['an address that Cleo has now', [], ['cleo']],
      ['an address that Cleo has now', ['ana'], ['cleo']],
      ['an address that Cleo has now', ['cleo'], []],
      ['an address that Cleo has now', ['ana', 'cleo'], []],
      ['an address that Cleo has now, after a move', [], ['cleo']],
      ['an address that Cleo has now, after a move', ['cleo'], []],
      ['an earlier address of both', [], ['ana', 'cleo']],
      ['an earlier address of both', ['ana'], ['cleo']],
      ['an earlier address of both', ['cleo'], ['ana']],
      ['an earlier address of both', ['ana', 'cleo'], []],
      ['an address of nobody', [], []],
      ['an address of nobody', ['ana'], []],
    ];
    const all = Object.keys(NEW_CODES).flatMap((code) =>
      CASES.map((one) => [code, ...one] as [string, ...Case]),
    );

    it.each(all)('%s is %s, and here are %j: left out are %j', async (code, name, here, gone) => {
      before.records.clear();
      const people = Object.entries(BACKUPS[name]!);
      const nameless: string[] = [];
      for (const [person, addresses] of people) {
        const linkCode = fakeCode(person);
        putCustomer(before.records, addresses.at(-1)!, { linkCode });
        const customerIds = addresses.map(fakeId);
        before.records.set(`unsubscribeLinks/${linkCode}`, { customerIds });
        for (const address of addresses.slice(0, -1)) {
          before.records.set(`movedAddresses/${fakeId(address)}`, { linkCode });
        }
        // Each address got a campaign of its own, because two people can have had the same one.
        for (const address of addresses) {
          const id = `${person}-${address}`;
          const counts = fakeCounts(1, { sent: 1 });
          before.records.set(`campaigns/${id}`, fakeCampaign(id, 'finished', { counts }));
          before.records.set(
            `campaigns/${id}/recipients/${fakeId(address)}`,
            fakeRecipient(address, 'sent', { linkCode }),
          );
          if (gone.includes(person)) nameless.push(id);
        }
        // She is here at an address that the backup does not know.
        if (here.includes(person)) putCustomer(now.records, `${person}-now`, { linkCode });
      }
      const addresses = NEW_CODES[code]!;
      removeWith('new', addresses.at(-1)!, ...addresses.slice(0, -1));

      expect((await run()).leftOut).toBe(gone.length);
      const codes = new Set(
        [...now.records]
          .filter(([path]) => path.startsWith('customers/'))
          .map(([, data]) => data['linkCode']),
      );
      const back = people.map(([person]) => person).filter((one) => codes.has(fakeCode(one)));
      expect(back).toEqual(people.map(([person]) => person).filter((one) => !gone.includes(one)));
      const erased = [...now.records]
        .filter(([, data]) => data['isErased'] === true)
        .map(([path]) => path.split('/')[1]);
      expect(erased.sort()).toEqual(nameless.sort());
      expect(await run()).toMatchObject({ writes: 0, leftOut: gone.length });
    });

    it('two addresses of one code can be those of two customers, and both are left out', async () => {
      const customerIds = ['old', 'bea'].map(fakeId);
      before.records.set(`unsubscribeLinks/${fakeCode('bea')}`, { customerIds });
      removeWith('new', 'ana', 'old');
      expect((await run()).leftOut).toBe(2);
      expect([customer('ana'), customer('bea')]).toEqual([undefined, undefined]);
    });

    it('an address of somebody who was deleted before the backup is nobody any more', async () => {
      const link = { customerIds: [fakeId('dora')] };
      before.records.set(`unsubscribeLinks/${fakeCode('dora')}`, link);
      before.records.set(`erasures/${fakeCode('dora')}`, request('dora', true));
      removeWith('new', 'dora');
      expect((await run()).leftOut).toBe(0);
      expect([customer('ana'), customer('bea')]).toEqual([
        fakeCustomer('ana'),
        fakeCustomer('bea'),
      ]);
    });
  });

  it.each([
    ['the customers', () => at(`unsubscribeLinks/${fakeCode('bea')}`) !== undefined, false],
    ['the first recipients', () => customer('bea') !== undefined, true],
    ['the campaign itself', () => at(recipientAt('ana')) !== undefined, true],
  ])('is found when it is saved right before the step with %s', async (_name, isNext, isHere) => {
    putCampaign(['ana', 'bea']);
    if (isHere) putCustomer(now.records, 'ana', { linkCode: fakeCode('new') });
    beforeStep(isNext, () => {
      // She moves, and is deleted at an address that the backup does not know.
      now.records.delete(`customers/${fakeId('ana')}`);
      removeWith('new', 'ann', 'ana');
    });
    await run();
    expect([customer('ana'), customer('bea')]).toEqual([undefined, fakeCustomer('bea')]);
    expect(at(recipientAt('ana'))).toEqual(fakeRecipient('ana', 'sent', NOBODY));
    expect(at(recipientAt('bea'))).toEqual(fakeRecipient('bea', 'sent'));
  });
});

describe('requests that only the backup has', () => {
  const link = (name: string, ...addresses: string[]) =>
    before.records.set(`unsubscribeLinks/${fakeCode(name)}`, {
      customerIds: addresses.map(fakeId),
    });
  const erasures = () => [...now.records.keys()].filter((path) => path.startsWith('erasures/'));

  it('are saved a few at a time, after the links that the cloud job needs', async () => {
    const names = Array.from({ length: 11 }, (_, index) => `c${index}`);
    for (const name of names) {
      link(name, name);
      before.records.set(`erasures/${fakeCode(name)}`, request(name, name === 'c0'));
    }
    const { tallies, writes } = await run();
    expect(tallies.erasures).toEqual({ add: 11, change: 0, same: 0 });
    expect(now.saved.map(({ length }) => length)).toEqual([11, 5, 5, 1]);
    expect(writes).toBe(22);
    expect(new Set(erasures().map((path) => at(path)!['done']))).toEqual(new Set([false]));
  });

  it('are not saved for somebody who is a customer now, also at another address', async () => {
    link('ana', 'ana', 'ann');
    before.records.set(`erasures/${fakeCode('ana')}`, request('ana', true));
    putCustomer(before.records, 'ana');
    putCustomer(now.records, 'ann', { linkCode: fakeCode('ana') });
    const { tallies, leftOut } = await run();
    expect(tallies.erasures).toEqual({ add: 0, change: 0, same: 1 });
    expect([leftOut, erasures()]).toEqual([0, []]);
    // Restoring never deletes, and never adds her a second time.
    expect(customer('ann')).toBeDefined();
    expect(customer('ana')).toBeUndefined();
  });

  it('are not saved when the address does not belong to the link, because the rules refuse it', async () => {
    link('ana', 'other');
    before.records.set(`erasures/${fakeCode('ana')}`, request('ana'));
    before.records.set(`erasures/${fakeCode('bea')}`, request('bea'));
    expect((await run()).tallies.erasures).toEqual({ add: 0, change: 0, same: 2 });
    expect(erasures()).toEqual([]);
  });

  it('stay as they are when another device saves one, or brings her back, meanwhile', async () => {
    for (const name of ['ana', 'bea', 'cleo']) {
      link(name, name);
      before.records.set(`erasures/${fakeCode(name)}`, request(name, true));
    }
    const planned = await plan();
    now.records.set(`erasures/${fakeCode('ana')}`, request('ana', true));
    putCustomer(now.records, 'bea');
    putCustomer(now.records, 'cleo', { linkCode: fakeCode('new') });
    await run(Promise.resolve(planned));
    expect(at(`erasures/${fakeCode('ana')}`)).toEqual(request('ana', true));
    expect(at(`erasures/${fakeCode('bea')}`)).toBeUndefined();
    expect(at(`erasures/${fakeCode('cleo')}`)).toMatchObject({ customerId: fakeId('cleo') });
  });
});
