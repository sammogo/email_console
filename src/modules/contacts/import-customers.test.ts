import { describe, expect, it, vi } from 'vitest';
import { fakeServices } from '../../adapters/fakes/fake-services.ts';
import { checkRecipient, unsubscribe } from '../suppression/do-not-send.ts';
import { unsubscribedAddresses } from '../suppression/import-status.ts';
import { applyChoices, combineRows, type Choice } from '../suppression/same-address.ts';
import { checkRows, chooseColumns, readCustomerFile } from './customer-file.ts';
import { addCustomer, editCustomer, type Customer } from './customers.ts';
import {
  decideImport,
  importCustomers,
  ITEMS_PER_STEP,
  type ImportProgress,
} from './import-customers.ts';

const HEADINGS = ['Email', 'First name', 'Last name', 'Status'];
const ANA = 'ana@example.com';
const FIRST = new Date('2026-01-01T09:00:00.000Z');
type Services = ReturnType<typeof fakeServices>;

/** Imports rows with an address, first name, last name and status, in the way of the import page. */
const importRows = async (
  services: Services,
  rows: string[][],
  choices: [string, Choice][] = [],
) => {
  const file = {
    headings: HEADINGS,
    rows: rows.map((fields, index) => ({ number: index + 2, fields })),
    unreadable: false,
  };
  const checked = checkRows(file, chooseColumns(HEADINGS));
  const { customers } = applyChoices(combineRows(checked.ready), new Map(choices));
  const steps: ImportProgress[] = [];
  const blocked = unsubscribedAddresses(checked, file.rows);
  const report = await importCustomers(services, customers, blocked, (step) => steps.push(step));
  return { report, steps };
};
const saved = async (services: Services, email = ANA) =>
  (await services.customers.list(2000)).find((customer) => customer.email === email);
const entryOf = async ({ sha256, suppressions }: Services, email = ANA) =>
  suppressions.entries.get(await sha256(email));
const add = async (services: Services, firstName: string, lastName = '') => {
  const added = await addCustomer(services, { email: ANA, firstName, lastName });
  if (added.status !== 'added') throw new Error('She was not added.');
  return added.customer;
};
const many = (count: number) =>
  Array.from({ length: count }, (_, index) => [`c${index}@example.com`, 'Zoe', '', '']);
const counts = (added: number, updated: number, unchanged: number) => ({
  added,
  updated,
  unchanged,
  finished: added + updated + unchanged,
  total: added + updated + unchanged,
});

describe('EC-010 AC-1, AC-4: new customers', () => {
  it('are added with their own link, and may receive campaigns', async () => {
    const services = fakeServices();
    const { report } = await importRows(services, [
      [ANA, 'Ana', 'Lopez', 'Subscribed'],
      ['mia@example.com', 'Mia', '', 'Never subscribed'],
      ['zoe@example.com', '', '', ''],
    ]);
    expect(report).toEqual(counts(3, 0, 0));
    expect(await services.customers.count()).toBe(3);
    const id = await services.sha256(ANA);
    const ana = await saved(services);
    expect(ana).toEqual({
      id,
      email: ANA,
      firstName: 'Ana',
      lastName: 'Lopez',
      linkCode: '01'.repeat(16),
      createdAt: services.clock.now(),
    });
    expect(services.customers.links.get('01'.repeat(16))).toEqual([id]);
    expect(services.customers.links.size).toBe(3);
    expect(services.suppressions.entries.size).toBe(0);
    expect(checkRecipient(ANA, await entryOf(services)).mayReceive).toBe(true);
  });

  it('keep the choice for a neutral greeting', async () => {
    const services = fakeServices();
    const rows = [
      [ANA, 'Ana', '', ''],
      [ANA, 'Mia', '', ''],
    ];
    const { report } = await importRows(services, rows, [[ANA, 'neutral']]);
    expect(report).toEqual(counts(1, 0, 0));
    const neutral = { firstName: '', lastName: '', neutralGreeting: true };
    expect(await saved(services)).toMatchObject(neutral);

    const again = await importRows(services, rows, [[ANA, 1]]);
    expect(again.report).toEqual(counts(0, 0, 1));
    expect(await saved(services)).toMatchObject(neutral);
  });

  it('are nobody in a file without any address', async () => {
    const services = fakeServices();
    const { report, steps } = await importRows(services, [['', 'Ana', '', 'Unsubscribed']]);
    expect(report).toEqual(counts(0, 0, 0));
    expect(steps).toEqual([counts(0, 0, 0)]);
  });
});

it('EC-010 AC-2: importing the same file again writes nothing', async () => {
  const services = fakeServices();
  const rows = [...many(400), [ANA, 'Ana', 'Lopez', 'Unsubscribed'], ['mia@', '', '', '']];
  expect((await importRows(services, rows)).report).toEqual(counts(401, 0, 0));
  expect(services.customers.writes).toBe(2 * 401 + 1);
  const before = await services.customers.list(2000);
  const links = [...services.customers.links];
  const entries = [...services.suppressions.entries];

  services.clock.advanceMinutes(60);
  expect((await importRows(services, rows)).report).toEqual(counts(0, 0, 401));
  expect(services.customers.writes).toBe(2 * 401 + 1);
  expect(await services.customers.list(2000)).toEqual(before);
  expect([...services.customers.links]).toEqual(links);
  expect([...services.suppressions.entries]).toEqual(entries);
});

describe('EC-010 AC-3: a blocked customer', () => {
  const unsubscribed = { unsubscribedAt: FIRST, unsubscribedVia: 'owner' };
  const bounced = { bouncedAt: FIRST };
  const entries = [unsubscribed, bounced, { ...unsubscribed, ...bounced }, 'damaged' as const];
  const statuses = ['Subscribed', 'Never subscribed', '', 'Anything'];

  it.each(entries.flatMap((entry) => statuses.map((status) => ({ entry, status }))))(
    'stays blocked in the same way (%j)',
    async ({ entry, status }) => {
      const services = fakeServices();
      const id = await services.sha256(ANA);
      services.suppressions.entries.set(id, entry);
      // The first import adds her, and the second finds her.
      for (const expected of [counts(1, 0, 0), counts(0, 0, 1)]) {
        const { report } = await importRows(services, [[ANA, 'Ana', '', status]]);
        expect(report).toEqual(expected);
        expect([...services.suppressions.entries]).toEqual([[id, entry]]);
      }
    },
  );

  it.each([
    [unsubscribed, unsubscribed],
    ['damaged' as const, 'damaged'],
  ])('keeps her first entry when the file says "Unsubscribed" (%#)', async (entry, expected) => {
    const services = fakeServices();
    const { id } = await add(services, 'Ana');
    services.suppressions.entries.set(id, entry);
    const { report } = await importRows(services, [[ANA, 'Ana', '', 'Unsubscribed']]);
    expect(report).toEqual(counts(0, 0, 1));
    expect(await entryOf(services)).toEqual(expected);
    expect(services.customers.writes).toBe(0);
  });

  it('keeps her bounce when the file adds an unsubscribe', async () => {
    const services = fakeServices();
    const { id } = await add(services, 'Ana');
    services.suppressions.entries.set(id, bounced);
    const { report } = await importRows(services, [[ANA, 'Ana', '', 'Unsubscribed']]);
    expect(report).toEqual(counts(0, 1, 0));
    expect(await entryOf(services)).toEqual({
      ...bounced,
      unsubscribedAt: services.clock.now(),
      unsubscribedVia: 'import',
    });
  });
});

describe('EC-010 AC-5: the status "Unsubscribed"', () => {
  it.each(['Unsubscribed', ' UNSUBSCRIBED '])('blocks a new customer (%j)', async (status) => {
    const services = fakeServices();
    const { report } = await importRows(services, [[ANA, 'Ana', '', status]]);
    expect(report).toEqual(counts(1, 0, 0));
    const entry = await entryOf(services);
    expect(entry).toEqual({
      unsubscribedAt: services.clock.now(),
      unsubscribedVia: 'import',
    });
    expect(checkRecipient(ANA, entry)).toEqual({ mayReceive: false, reasons: ['unsubscribed'] });
  });

  it('blocks an address when only one of its rows says so', async () => {
    const services = fakeServices();
    const { report } = await importRows(services, [
      [ANA, 'Ana', '', 'Subscribed'],
      [ANA, '', 'Lopez', 'Unsubscribed'],
      [ANA, 'ANA', '', 'Subscribed'],
      ['mia@example.com', 'Mia', '', 'Subscribed'],
    ]);
    expect(report).toEqual(counts(2, 0, 0));
    expect([...services.suppressions.entries.keys()]).toEqual([await services.sha256(ANA)]);
  });

  it('blocks the address of a row with a problem without adding her', async () => {
    const services = fakeServices();
    const { report } = await importRows(services, [
      [ANA, 'a'.repeat(101), '', 'Unsubscribed'],
      ['Stone', 'Mia', '', 'mia@example.com', 'Unsubscribed'],
      ['zoe@example.com', 'Zoe', '', ''],
      ['zoe@example.com', 'a'.repeat(101), '', 'Unsubscribed'],
    ]);
    expect(report).toEqual({ added: 1, updated: 0, unchanged: 0, finished: 3, total: 3 });
    expect((await services.customers.list(50)).map(({ email }) => email)).toEqual([
      'zoe@example.com',
    ]);
    for (const email of [ANA, 'mia@example.com', 'zoe@example.com']) {
      expect(await entryOf(services, email)).toMatchObject({ unsubscribedVia: 'import' });
    }
  });

  it('is saved first, so that a limit does not leave these addresses open', async () => {
    const services = fakeServices();
    services.customers.stepsUntilLimit = 1;
    const { report } = await importRows(services, [...many(400), [ANA, '', '', 'Unsubscribed']]);
    expect(report.finished).toBe(ITEMS_PER_STEP);
    expect(await entryOf(services)).toMatchObject({ unsubscribedVia: 'import' });
  });
});

describe('EC-010 AC-6: an existing customer', () => {
  it('keeps her name, and only gets what is missing', async () => {
    const services = fakeServices();
    const ana = await add(services, 'Ana');
    await services.groups.add({ id: 'loyal', name: 'Loyal' });
    await services.customers.setInGroup(ana, 'loyal', true);
    services.clock.advanceMinutes(60);
    const { report } = await importRows(services, [[ANA, 'ANA', 'Lopez', '']]);
    expect(report).toEqual(counts(0, 1, 0));
    expect(await saved(services)).toEqual({ ...ana, lastName: 'Lopez', groupIds: ['loyal'] });
    expect([...services.customers.links]).toEqual([[ana.linkCode, [ana.id]]]);
    expect(services.customers.writes).toBe(1);
  });

  it.each([
    ['Ana', '', 'Mia', 'Stone', 'Ana', '', false],
    ['Ana', 'Lopez', 'Mia', 'Stone', 'Ana', 'Lopez', false],
    ['', 'Lopez', 'Ana', 'Lopez', 'Ana', 'Lopez', true],
    ['', '', 'Mia', 'Stone', 'Mia', 'Stone', true],
    ['Ana', '', '', '', 'Ana', '', false],
  ])(
    '"%s" "%s" with "%s" "%s" in the file becomes "%s" "%s"',
    async (first, last, fileFirst, fileLast, firstName, lastName, changed) => {
      const services = fakeServices();
      const ana = await add(services, first, last);
      const { report } = await importRows(services, [[ANA, fileFirst, fileLast, '']]);
      expect(report).toEqual(changed ? counts(0, 1, 0) : counts(0, 0, 1));
      expect(await saved(services)).toEqual({ ...ana, firstName, lastName });
      expect(services.customers.writes).toBe(changed ? 1 : 0);
    },
  );

  it.each([
    ['', true],
    ['Ana', false],
  ])('gets a neutral greeting only without a name ("%s")', async (name, changed) => {
    const services = fakeServices();
    const ana = await add(services, name);
    const rows = [
      [ANA, 'Mia', '', ''],
      [ANA, 'Zoe', '', ''],
    ];
    const { report } = await importRows(services, rows, [[ANA, 'neutral']]);
    expect(report).toEqual(changed ? counts(0, 1, 0) : counts(0, 0, 1));
    expect(await saved(services)).toEqual(changed ? { ...ana, neutralGreeting: true } : ana);
  });

  it('keeps a neutral greeting when she is edited or gets another address', async () => {
    const services = fakeServices();
    const rows = [
      [ANA, 'Mia', '', ''],
      [ANA, 'Zoe', '', ''],
    ];
    await importRows(services, rows, [[ANA, 'neutral']]);
    const before = (await saved(services))!;
    const typed = { email: 'new@example.com', firstName: '', lastName: 'Lopez' };
    await editCustomer(services, before, { ...typed, email: ANA });
    await editCustomer(services, before, typed);
    await importRows(services, [['new@example.com', 'Mia', '', '']]);
    expect(await saved(services, 'new@example.com')).toEqual({
      ...before,
      ...typed,
      id: await services.sha256('new@example.com'),
    });
  });
});

describe('EC-010 AC-7: an import that stops', () => {
  it('is completed by importing the same file again', async () => {
    const services = fakeServices();
    services.customers.stepsUntilLimit = 4;
    const { report, steps } = await importRows(services, many(1400));
    const finished = 4 * ITEMS_PER_STEP;
    expect(report).toEqual({
      ...counts(finished, 0, 0),
      total: 1400,
      failure: { error: expect.objectContaining({ code: 'resource-exhausted' }) as unknown },
    });
    expect(steps.map((step) => step.finished)).toEqual([0, 125, 250, 375, 500]);
    expect(await services.customers.count()).toBe(500);
    const first = await services.customers.list(2000);

    services.customers.stepsUntilLimit = Infinity;
    expect((await importRows(services, many(1400))).report).toEqual(counts(900, 0, 500));
    const all = await services.customers.list(2000);
    expect(new Set(all.map(({ email }) => email)).size).toBe(1400);
    expect(all).toHaveLength(1400);
    expect(all).toEqual(expect.arrayContaining(first));
    expect(services.customers.links.size).toBe(1400);
    expect(services.customers.writes).toBe(2800);
  });

  it('saves nothing without a connection', async () => {
    const services = fakeServices();
    services.customers.offline = true;
    const { report } = await importRows(services, many(3));
    expect(report).toMatchObject({ added: 0, finished: 0, total: 3 });
    expect(report.failure?.error).toMatchObject({ code: 'unavailable' });
  });
});

describe('EC-010: a change in another window after the preview', () => {
  const customer: Customer = {
    id: 'ana-id',
    email: ANA,
    firstName: 'Ana',
    lastName: '',
    linkCode: 'new',
    createdAt: FIRST,
  };
  const item = { id: 'ana-id', customer, unsubscribedAt: FIRST };
  const imported = { unsubscribedAt: FIRST, unsubscribedVia: 'import' };

  it('adds a customer who was deleted meanwhile', async () => {
    const services = fakeServices();
    await services.customers.remove(await add(services, 'Ana'));
    const { report } = await importRows(services, [[ANA, 'Ana', '', '']]);
    expect(report).toEqual(counts(1, 0, 0));
  });

  it('counts a customer as added when only the answer was lost, and saves nothing twice', () => {
    const entries = (entry?: typeof imported) => [{ id: 'ana-id', entry }];
    const before = { customer: undefined, moved: false, entries: entries() };
    expect(decideImport(item, before)).toEqual({
      result: 'added',
      add: customer,
      blocks: entries(imported),
    });
    expect(decideImport(item, { customer, moved: false, entries: entries(imported) })).toEqual({
      result: 'added',
      blocks: [],
    });
  });
});

describe('EC-010 AC-3: the same file after the address of a customer was changed', () => {
  const OLD = 'old@example.com';
  const FILE = `Email,First name,Status\n${OLD},Ana,Subscribed`;

  const importFile = async (services: Services, text = FILE) => {
    const opened = await readCustomerFile(new Blob([text]));
    if (opened.status !== 'opened') throw new Error(opened.status);
    const checked = checkRows(opened.file, chooseColumns(opened.file.headings));
    const { customers } = applyChoices(combineRows(checked.ready), new Map());
    const blocked = unsubscribedAddresses(checked, opened.file.rows);
    return importCustomers(services, customers, blocked, () => undefined);
  };
  const onlyCustomer = async (services: Services) => {
    const customers = await services.customers.list(5);
    expect(customers).toHaveLength(1);
    return customers[0]!;
  };
  const changeAddress = async (services: Services, email = 'new@example.com') => {
    const typed = { email, firstName: 'Ana', lastName: '' };
    const edited = await editCustomer(services, await onlyCustomer(services), typed);
    expect(edited.status).toBe('saved');
  };
  const mayReceive = async (services: Services, email: string) =>
    checkRecipient(email, await entryOf(services, email)).mayReceive;
  const UNSUBSCRIBED = FILE.replace('Subscribed', 'Unsubscribed');

  it('keeps both addresses blocked when she unsubscribed before the change', async () => {
    const services = fakeServices();
    await importFile(services);
    await unsubscribe(services, await onlyCustomer(services));
    await changeAddress(services);
    await importFile(services);
    expect(await mayReceive(services, OLD)).toBe(false);
    expect(await mayReceive(services, 'new@example.com')).toBe(false);
  });

  it('AC-2: does not add her a second time', async () => {
    const services = fakeServices();
    await importFile(services);
    await changeAddress(services);
    expect(await importFile(services)).toMatchObject({ added: 0 });
    expect(await services.customers.count()).toBe(1);
  });

  it('does not make her reachable again when she unsubscribed after the change', async () => {
    const services = fakeServices();
    await importFile(services);
    await changeAddress(services);
    await unsubscribe(services, await onlyCustomer(services));
    await importFile(services);
    const reachable: string[] = [];
    for (const { email } of await services.customers.list(5)) {
      if (await mayReceive(services, email)) reachable.push(email);
    }
    expect(reachable).toEqual([]);
  });

  it('AC-2: counts her old address as unchanged and writes nothing', async () => {
    const services = fakeServices();
    await importFile(services);
    await changeAddress(services);
    const before = services.customers.writes;
    expect(await importFile(services)).toEqual(counts(0, 0, 1));
    expect(services.customers.writes).toBe(before);
  });

  it('blocks every address she has had when the owner unsubscribes her', async () => {
    const services = fakeServices();
    await importFile(services);
    await changeAddress(services);
    await changeAddress(services, 'third@example.com');
    const bounced = { bouncedAt: FIRST };
    services.suppressions.entries.set(await services.sha256(OLD), 'damaged');
    services.suppressions.entries.set(await services.sha256('new@example.com'), bounced);
    const owner = { unsubscribedAt: services.clock.now(), unsubscribedVia: 'owner' };
    expect(await unsubscribe(services, await onlyCustomer(services))).toEqual(owner);
    expect(await entryOf(services, 'third@example.com')).toEqual(owner);
    expect(await entryOf(services, 'new@example.com')).toEqual({ ...bounced, ...owner });
    expect(await entryOf(services, OLD)).toBe('damaged');
  });

  it('AC-5: an "Unsubscribed" row with an earlier address blocks her current one too', async () => {
    const services = fakeServices();
    await importFile(services);
    await changeAddress(services);
    await changeAddress(services, 'third@example.com');
    expect(await importFile(services, UNSUBSCRIBED)).toEqual(counts(0, 1, 0));
    const entry = { unsubscribedAt: services.clock.now(), unsubscribedVia: 'import' };
    for (const email of [OLD, 'new@example.com', 'third@example.com']) {
      expect(await entryOf(services, email)).toEqual(entry);
    }
    services.clock.advanceMinutes(60);
    expect(await importFile(services, UNSUBSCRIBED)).toEqual(counts(0, 0, 1));
    expect(await entryOf(services, 'third@example.com')).toEqual(entry);
  });

  it('AC-5: an "Unsubscribed" row with her current address blocks the earlier ones too', async () => {
    const services = fakeServices();
    await importFile(services);
    await changeAddress(services);
    await importFile(services, UNSUBSCRIBED.replace(OLD, 'new@example.com'));
    expect(await mayReceive(services, OLD)).toBe(false);
    expect(await mayReceive(services, 'new@example.com')).toBe(false);
  });

  it('AC-5: a problem row with an earlier address blocks her current one too', async () => {
    const services = fakeServices();
    await importFile(services);
    await changeAddress(services);
    const report = await importFile(services, UNSUBSCRIBED.replace('Ana', 'a'.repeat(101)));
    expect(report).toMatchObject({ added: 0, updated: 0, unchanged: 0, finished: 1 });
    expect(await mayReceive(services, 'new@example.com')).toBe(false);
  });

  it('finds her again after she moves back to an earlier address', async () => {
    const services = fakeServices();
    await importFile(services);
    await changeAddress(services);
    await changeAddress(services, OLD);
    const file = `${FILE}\nnew@example.com,Ana,Subscribed`;
    expect(await importFile(services, file)).toEqual(counts(0, 0, 2));
    expect((await onlyCustomer(services)).email).toBe(OLD);
    await importFile(services, UNSUBSCRIBED);
    expect(await mayReceive(services, OLD)).toBe(false);
    expect(await mayReceive(services, 'new@example.com')).toBe(false);
  });

  it.each([false, true])(
    'does not bring back the old address of a deleted customer (unsubscribed: %s)',
    async (isUnsubscribed) => {
      const services = fakeServices();
      await importFile(services);
      await changeAddress(services);
      if (isUnsubscribed) await unsubscribe(services, await onlyCustomer(services));
      await services.customers.remove(await onlyCustomer(services));
      expect(await importFile(services)).toEqual(counts(0, 0, 1));
      expect(await services.customers.count()).toBe(0);
      expect(await mayReceive(services, OLD)).toBe(!isUnsubscribed);
    },
  );

  it('lets the owner add an earlier address by hand, and keeps its block', async () => {
    const services = fakeServices();
    await importFile(services);
    await changeAddress(services);
    await unsubscribe(services, await onlyCustomer(services));
    const added = await addCustomer(services, { email: OLD, firstName: 'Mia', lastName: '' });
    expect(added.status).toBe('added');
    expect(await services.customers.count()).toBe(2);
    expect(await mayReceive(services, OLD)).toBe(false);
    expect(await importFile(services)).toEqual(counts(0, 0, 1));
  });
});

it('EC-010: a store that fits only a part of a step gets the rest again', async () => {
  const services = fakeServices();
  const save = services.customers.saveImport.bind(services.customers);
  const saveImport = vi
    .spyOn(services.customers, 'saveImport')
    .mockImplementation((items) => save(items.slice(0, 2)));
  const { report, steps } = await importRows(services, many(5));
  expect(report).toEqual(counts(5, 0, 0));
  expect(steps.map((step) => step.finished)).toEqual([0, 2, 4, 5]);
  expect(saveImport).toHaveBeenCalledTimes(3);
});

it('EC-010: a full step needs at most 500 records', () => {
  expect(ITEMS_PER_STEP).toBe(125);
});
