/**
 * EC-035, EC-046: random stories that compare every number and list of the summary with what the restore
 * really changes. What is expected here is only counted in the records before and after it.
 */
import { expect, it } from 'vitest';
import { FakeBackups } from '../../adapters/fakes/fake-backups.ts';
import { FakeClock } from '../../adapters/fakes/fake-clock.ts';
import {
  FAKE_DATE,
  fakeBackupFile,
  fakeCampaign,
  fakeCode,
  fakeCounts,
  fakeDraft,
  fakeId,
  fakePicture,
  fakeRecipient,
  fakeTemplate,
  hashOf,
  putCustomer,
} from '../../adapters/fakes/fake-records.ts';
import { isSame } from '../../shared/is-same.ts';
import { planRestore } from './plan-restore.ts';
import { openBackup, type OpenedBackup } from './read-backup.ts';
import { summarize, type RestoreSummary, type SummaryKind } from './restore-summary.ts';
import { restore } from './restore.ts';

type Records = Map<string, Record<string, unknown>>;
type Random = (below: number) => number;
const clock = new FakeClock();
const sha256 = (text: string) => Promise.resolve(hashOf(text));

/** Always the same numbers for the same story. */
const randomOf = (seed: number): Random => {
  let state = seed;
  return (below) => {
    state = (state * 48_271) % 2_147_483_647;
    return state % below;
  };
};
const inside = (records: Records, path: RegExp) =>
  [...records].filter(([one]) => path.test(one)).map(([one, data]) => ({ path: one, data }));

const ADDRESSES = ['a0', 'a1', 'a2', 'a3', 'a4', 'a5'];
const NAMES = ['Loyal', 'LOYAL', 'Best', 'Summer', 'Loyal (2)'];
const STATUSES = ['draft', 'preparing', 'running', 'paused', 'cancelled', 'finished'];

/** Gives a customer another address, when she is there and nobody has it. */
function move(records: Records, id: string, next: string) {
  const linkCode = records.get(`customers/${id}`)?.['linkCode'];
  if (!linkCode || records.has(`customers/${fakeId(next)}`)) return;
  const entry = records.get(`suppressions/${id}`);
  records.delete(`customers/${id}`);
  putCustomer(records, next, { linkCode });
  records.set(`movedAddresses/${id}`, { linkCode });
  if (entry) records.set(`suppressions/${fakeId(next)}`, entry);
}

/** Something that happens in the panel, with every record that the panel then saves. */
function change(records: Records, random: Random, newId: () => string) {
  const one = <T>(list: readonly T[]): T => list[random(list.length)]!;
  const address = one(ADDRESSES);
  const id = fakeId(address);
  const customer = records.get(`customers/${id}`);
  const code = customer?.['linkCode'] as string;
  const block = { unsubscribedAt: FAKE_DATE, unsubscribedVia: 'owner' };
  /** Up to `count` pictures, which are sometimes equal to earlier ones. */
  const putPictures = (owner: string, count: number) => {
    for (let number = 1; number <= count; number++) {
      records.set(`${owner}/pictures/${number}`, fakePicture(random(3)));
    }
  };
  const actions: (() => void)[] = [
    () => {
      if (!customer) putCustomer(records, address, { linkCode: fakeCode(newId()) });
      else records.set(`customers/${id}`, { ...customer, lastName: newId() });
    },
    () => {
      if (!customer) return;
      records.delete(`customers/${id}`);
      const request = { customerId: id, requestedAt: FAKE_DATE, done: random(2) === 0 };
      if (!records.has(`erasures/${code}`)) records.set(`erasures/${code}`, request);
    },
    () => {
      move(records, id, one(ADDRESSES));
    },
    () => void (customer && records.set(`suppressions/${id}`, block)),
    () => void (customer && records.set(`unsubscribes/${code}`, { at: FAKE_DATE, applied: false })),
    () => {
      const groupId = one(['g0', 'g1', 'g2']);
      const old = records.get(`groups/${groupId}`)?.['name'] as string | undefined;
      const name = one(NAMES);
      const entry = `groupNames/${hashOf(name.toLowerCase())}`;
      if (records.has(entry) && records.get(entry)!['groupId'] !== groupId) return;
      if (old) records.delete(`groupNames/${hashOf(old.toLowerCase())}`);
      if (old && random(3) === 0) return void records.delete(`groups/${groupId}`);
      records.set(entry, { groupId });
      records.set(`groups/${groupId}`, { name });
    },
    () => {
      const path = `templates/${one(['t0', 't1'])}`;
      for (const picture of inside(records, new RegExp(`^${path}/`))) records.delete(picture.path);
      if (records.has(path) && random(3) === 0) return void records.delete(path);
      // Sometimes only the pictures change.
      if (!records.has(path) || random(2) === 0) records.set(path, fakeTemplate(newId()));
      putPictures(path, random(4));
    },
    () => void records.set('settings/sending', { dailyLimit: 50 + random(3) * 100 }),
    () => {
      records.set('settings/business', { name: newId(), address: '', email: '', phone: '' });
    },
    () => {
      const [draft] = inside(records, /^campaigns\/[^/]+$/).filter(
        ({ data }) => data['status'] === 'draft',
      );
      // A draft is deleted, or sent.
      if (!draft) return;
      if (random(2) === 0) records.delete(draft.path);
      else records.set(draft.path, fakeCampaign('Sent', 'running', { counts: fakeCounts(1) }));
    },
    () => {
      const name = newId();
      const status = one(STATUSES);
      const path = `campaigns/${name}`;
      if (status === 'draft') return void records.set(path, fakeDraft(name));
      const people = ADDRESSES.slice(0, 1 + random(3));
      const result = status === 'finished' ? 'sent' : one(['waiting', 'sending', 'sent']);
      const sent = result === 'sent' ? people.length : 0;
      // The backup leaves out the recipients of some old campaigns.
      if (status !== 'finished' || random(2) === 0) {
        for (const person of people) {
          records.set(`${path}/recipients/${fakeId(person)}`, fakeRecipient(person, result));
        }
      }
      if (status === 'preparing') {
        const attempt = { status, attemptId: 'a'.repeat(32), progressAt: FAKE_DATE };
        return void records.set(path, fakeDraft(name, attempt));
      }
      const pictureCount = random(4);
      // An earlier restore can have left some out.
      putPictures(path, random(3) === 0 ? 0 : pictureCount);
      const counts = fakeCounts(people.length, { sent });
      records.set(path, fakeCampaign(name, status, { counts, pictureCount }));
    },
  ];
  one(actions)();
}

const PATHS: Record<SummaryKind, RegExp> = {
  customers: /^customers\//,
  groups: /^groups\//,
  templates: /^templates\/[^/]+$/,
  settings: /^settings\//,
  blocks: /^suppressions\//,
  campaigns: /^campaigns\/[^/]+$/,
  recipients: /^campaigns\/[^/]+\/recipients\//,
  links: /^unsubscribeLinks\//,
  moved: /^movedAddresses\//,
  pictures: /\/pictures\//,
  erasures: /^erasures\//,
};

/** The link codes of everybody who was deleted, by her code or by an address of a newer code. */
function deletedIn({ records }: OpenedBackup, before: Records): Set<unknown> {
  const deleted = new Set<unknown>(records.erasures.map(({ path }) => path.split('/')[1]));
  const text = JSON.stringify([records.unsubscribeLinks, records.erasures]);
  const here = inside(before, PATHS.customers).map(({ data }) => data['linkCode']);
  for (const { path } of inside(before, PATHS.erasures)) {
    const code = path.split('/')[1]!;
    deleted.add(code);
    if (text.includes(code)) continue;
    const ids = before.get(`unsubscribeLinks/${code}`)!['customerIds'] as string[];
    for (const id of ids) {
      const having = records.customers.filter(({ path: one }) => one === `customers/${id}`);
      const link = (one: unknown) =>
        records.unsubscribeLinks.find(
          ({ path: other }) => other === `unsubscribeLinks/${String(one)}`,
        );
      const had = records.customers.filter(({ data }) =>
        (link(data['linkCode'])!.data['customerIds'] as string[]).includes(id),
      );
      // Whoever has the address in the backup, and only without her those who had it earlier.
      for (const { data } of having.length > 0 ? having : had) {
        if (!here.includes(data['linkCode'])) deleted.add(data['linkCode']);
      }
    }
  }
  return deleted;
}

/** The summary as it must be, counted in what is really there. */
function count(backup: OpenedBackup, before: Records, after: Records, saved: string[][]) {
  const file: Records = new Map(
    Object.values(backup.records).flatMap((list) => list.map(({ path, data }) => [path, data])),
  );
  /** A template is what the owner sees, so it has its pictures. */
  const whole = (records: Records, kind: SummaryKind, path: string) =>
    kind === 'templates'
      ? inside(records, new RegExp(`^${path}(/|$)`)).sort((a, b) => (a.path < b.path ? -1 : 1))
      : records.get(path);
  const deleted = deletedIn(backup, before);
  const isDeleted = ({ data }: { data: Record<string, unknown> }) => deleted.has(data['linkCode']);
  const tallyOf = (kind: SummaryKind) => {
    const changed = inside(after, PATHS[kind]).filter(
      ({ path }) => !isSame(whole(before, kind, path), whole(after, kind, path)),
    );
    const add = changed.filter(({ path }) => !before.has(path)).length;
    const paths = new Set(changed.map(({ path }) => path));
    const same = inside(file, PATHS[kind]).filter(
      (one) => !paths.has(one.path) && !(kind === 'customers' && isDeleted(one)),
    ).length;
    return { add, change: changed.length - add, same };
  };
  const kinds = Object.keys(PATHS) as SummaryKind[];

  const added = (kind: SummaryKind) =>
    inside(after, PATHS[kind]).filter(({ path }) => !before.has(path));
  const names = (list: { data: Record<string, unknown> }[]) =>
    list.map(({ data }) => data['name'] as string).sort();
  const has = (records: Records, path: string, list: string) =>
    [...records.keys()].some((one) => one.startsWith(`${path}/${list}/`));
  const returning = added('campaigns');
  const withStatus = (status: string) =>
    names(returning.filter(({ data }) => data['status'] === status));

  const inFile = (path: string, name: string) => file.get(path)?.[name];
  const renamed = inside(after, PATHS.groups).filter(
    ({ path, data }) => file.has(path) && inFile(path, 'name') !== data['name'],
  );
  const limit = after.get('settings/sending')?.['dailyLimit'] as number;
  const saysLimit = file.has('settings/sending');
  const isLower = saysLimit && inFile('settings/sending', 'dailyLimit') !== limit;
  const codes = Map.groupBy(inside(after, PATHS.customers), ({ data }) => data['linkCode']);
  return {
    madeAt: backup.createdAt,
    tallies: Object.fromEntries(kinds.map((kind) => [kind, tallyOf(kind)])),
    writes: saved.flat().length,
    // Whoever is in the backup, but not here afterwards.
    leftOut: new Set(
      inside(file, PATHS.customers)
        .filter(({ path, data }) => !after.has(path) && !codes.has(data['linkCode']))
        .map(({ data }) => data['linkCode']),
    ).size,
    twice: [...codes.values()].filter(
      (some) => some.length > 1 && some.some(({ path }) => file.has(path)),
    ).length,
    renamedGroups: renamed
      .filter(({ path }) => !before.has(path))
      .map(({ path, data }) => ({ name: inFile(path, 'name'), newName: data['name'] }))
      .sort((a, b) => (String(a.newName) < String(b.newName) ? -1 : 1)),
    keptGroups: names(renamed.filter(({ path }) => before.has(path))),
    ...(isLower && { keptLimit: limit }),
    drafts: withStatus('draft'),
    cancelled: withStatus('cancelled'),
    finished: withStatus('finished'),
    withoutRecipients: names(
      returning.filter(({ path, data }) => {
        const total = (data['counts'] as { total: number } | undefined)?.total ?? 0;
        return total > 0 && !has(after, path, 'recipients');
      }),
    ),
    withoutPictures: names(
      returning.filter(({ path, data }) => {
        const pictures = inside(after, new RegExp(`^${path}/pictures/`));
        return pictures.length < Number(data['pictureCount'] ?? 0);
      }),
    ),
  };
}

/** Nobody who was deleted comes back, and her name comes back nowhere. */
function expectNobodyBack(backup: OpenedBackup, before: Records, after: Records) {
  const deleted = deletedIn(backup, before);
  const named = [...inside(after, PATHS.customers), ...inside(after, PATHS.recipients)].filter(
    ({ path, data }) => !before.has(path) && deleted.has(data['linkCode']) && data['email'] !== '',
  );
  expect(named).toEqual([]);
}

/** The order of the names says nothing. */
const inOrder = (summary: RestoreSummary) => {
  const { current: _current, canPause: _canPause, ...others } = summary;
  return {
    ...others,
    renamedGroups: summary.renamedGroups.toSorted((a, b) => (a.newName < b.newName ? -1 : 1)),
    keptGroups: summary.keptGroups.toSorted(),
    drafts: summary.drafts.toSorted(),
    cancelled: summary.cancelled.toSorted(),
    finished: summary.finished.toSorted(),
    withoutRecipients: summary.withoutRecipients.toSorted(),
    withoutPictures: summary.withoutPictures.toSorted(),
  };
};

it('EC-035: every number and list of the summary is what the restore really does', async () => {
  const seen = {
    ...{ twice: 0, renamed: 0, kept: 0, limit: 0, pictures: 0, unsent: 0, change: 0 },
    ...{ leftOut: 0, requests: 0, newPictures: 0, oldAddress: 0 },
  };
  for (let story = 1; story <= 120; story++) {
    const random = randomOf(story * 15_485_863);
    let ids = 0;
    const newId = () => `n${story}x${(ids += 1)}`;
    const go = ({ records }: FakeBackups, turns: number) => {
      for (let turn = 0; turn < turns; turn++) change(records, random, newId);
    };
    const copy = ({ records }: FakeBackups) => {
      const other = new FakeBackups();
      for (const [path, data] of records) other.records.set(path, structuredClone(data));
      return other;
    };
    const open = async (from: FakeBackups) => {
      const opened = await openBackup(new Blob([await fakeBackupFile(from)]), sha256);
      if (opened.status !== 'opened') throw new Error(opened.status);
      return opened.backup;
    };
    const planOf = async (backups: FakeBackups, backup: OpenedBackup) =>
      (await planRestore({ backups, clock }, backup, () => true))!;
    const run = async (backups: FakeBackups, backup: OpenedBackup, isWanted = () => true) =>
      restore({ backups, clock, sha256 }, await planOf(backups, backup), isWanted, () => {});
    const check = async (name: string, now: FakeBackups, backup: OpenedBackup) => {
      const target = copy(now);
      const summary = summarize(await planOf(target, backup));
      expect(await run(target, backup)).toMatchObject({ status: 'done' });
      const real = count(backup, now.records, target.records, target.saved);
      expect(inOrder(summary), `story ${story}: ${name}`).toEqual(real);
      expectNobodyBack(backup, now.records, target.records);
      seen.leftOut += summary.leftOut;
      seen.requests += summary.tallies.erasures.add;
      seen.newPictures += summary.tallies.pictures.change;
      seen.twice += summary.twice;
      seen.renamed += summary.renamedGroups.length;
      seen.kept += summary.keptGroups.length;
      seen.limit += Number(summary.keptLimit !== undefined);
      seen.pictures += summary.withoutPictures.length;
      seen.unsent += summary.withoutRecipients.length;
      seen.change += summary.tallies.customers.change;
      return target;
    };

    const world = new FakeBackups();
    go(world, 25);
    for (const address of ADDRESSES) {
      if (random(3) > 0) move(world.records, fakeId(address), ADDRESSES[random(6)]!);
    }
    // While the backup was made, one group was renamed and another one got its name.
    const read = copy(world);
    if (random(3) === 0) read.records.set('groups/g3', { name: NAMES[random(NAMES.length)]! });
    const backup = await open(read);
    await check('everything was lost', new FakeBackups(), backup);
    // She added some of them again by hand, and deleted some of those.
    const byHand = new FakeBackups();
    go(byHand, 25);
    // Her list can be older than the backup, with an address that somebody has left since.
    for (const { path } of backup.records.movedAddresses) {
      const id = path.split('/')[1]!;
      const isUsed = [...backup.records.customers, ...inside(byHand.records, PATHS.customers)];
      if (isUsed.some((one) => one.path === `customers/${id}`) || random(2) === 0) continue;
      const code = fakeCode(newId());
      byHand.records.set(`unsubscribeLinks/${code}`, { customerIds: [id] });
      const request = { customerId: id, requestedAt: FAKE_DATE, done: true };
      byHand.records.set(`erasures/${code}`, request);
      seen.oldAddress += 1;
    }
    await check('everything was lost, and she started again', byHand, backup);
    await check('nothing changed', world, backup);
    // Some of these changes delete something.
    const later = copy(world);
    go(later, 12);
    const after = await check('there were changes', later, backup);
    const again = await check('the same file again', after, backup);
    expect(summarize(await planOf(again, backup)).writes).toBe(0);

    const stopped = copy(random(2) === 0 ? later : new FakeBackups());
    const steps = random(12);
    await run(stopped, backup, () => stopped.saved.length < steps);
    await check('an earlier restore stopped', stopped, backup);

    // A backup made after the restore holds what the restore brought back in another form.
    const second = await open(after);
    await check('a later backup, and everything was lost', new FakeBackups(), second);
    go(after, 6);
    await check('a later backup, and there were changes', after, second);
  }
  // The stories are worth something.
  for (const [name, times] of Object.entries(seen)) expect(times, name).toBeGreaterThan(20);
});
