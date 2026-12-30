// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeBackups } from '../adapters/fakes/fake-backups.ts';
import { fakeError } from '../adapters/fakes/fake-error.ts';
import {
  fakeBackupFile,
  fakeCampaign,
  fakeCounts,
  fakeDraft,
  fakeId,
  fakePicture,
  fakeTemplate,
  putCustomer,
} from '../adapters/fakes/fake-records.ts';
import { fakeServices } from '../adapters/fakes/fake-services.ts';
import type { RestoreSummary, Tally } from '../modules/backup/restore-summary.ts';
import { AskBeforeLeaving } from './AskBeforeLeaving.tsx';
import { useAddress } from './leaving.ts';
import { Restore } from './Restore.tsx';
import { ShownSummary } from './RestoreSummary.tsx';

const CHECKING = 'Checking the backup. This can take a few minutes. Nothing changes yet.';
const DONE = 'The backup was restored.';
const RESTORE = 'Restore this backup';
const details = { name: 'Sunny Shop', address: '1 Main Street', email: '', phone: '555' };

let before: FakeBackups;
beforeEach(() => {
  before = new FakeBackups();
  // jsdom has bytes of its own, but structuredClone() in the fake gives those of Node. A browser
  // has only one kind.
  vi.stubGlobal('Uint8Array', structuredClone(new Uint8Array()).constructor);
  // jsdom does not have these two functions of the browser.
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
    this.dispatchEvent(new Event('close'));
  };
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** The panel asks before a link is followed, because it watches the address. */
const WatchAddress = () => <p>{useAddress()}</p>;
const open = () => {
  const services = fakeServices();
  const onRestored = vi.fn();
  const view = render(
    <>
      <a href="#/customers">Customers</a>
      <Restore services={services} onRestored={onRestored} />
      <WatchAddress />
      <AskBeforeLeaving />
    </>,
  );
  return { ...view, services, onRestored, now: services.backups };
};
const input = () => screen.getByLabelText<HTMLInputElement>('Backup file');
const choose = async (text?: string) => {
  const content = text ?? (await fakeBackupFile(before));
  await userEvent.upload(input(), new File([content], 'backup.json', { type: 'application/json' }));
};
const press = (name: string) => userEvent.click(screen.getByRole('button', { name }));
const summary = () => screen.findByRole('region', { name: 'What will change' });
/** Holds back every change until the returned function is called. */
const holdBack = (backups: FakeBackups, from: (step: string) => boolean) => {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  backups.before = (step) => (from(step) ? held : undefined);
  return () => release();
};
const isChange = (step: string) => step === 'change';

describe('EC-035: restoring', () => {
  it('AC-1: shows first what will change, and saves it only after she confirms', async () => {
    putCustomer(before.records, 'ana');
    before.records.set('settings/business', details);
    const { now, onRestored } = open();
    await choose();
    const list = within(await summary()).getByRole('list', { name: 'Records in the backup' });
    expect([...list.children].map(({ textContent }) => textContent)).toEqual([
      'Customers: 1 to add, 0 to change, 0 stay as they are',
      'Groups: 0 to add, 0 to change, 0 stay as they are',
      'Templates: 0 to add, 0 to change, 0 stay as they are',
      'Pictures: 0 to add, 0 to change, 0 stay as they are',
      'Settings: 1 to add, 0 to change, 0 stay as they are',
      'Do-not-send list: 0 to add, 0 to change, 0 stay as they are',
      'Campaigns: 0 to add, 0 to change, 0 stay as they are',
      'Recipients of campaigns: 0 to add, 0 to change, 0 stay as they are',
      'Unsubscribe links: 1 to add, 0 to change, 0 stay as they are',
      'Earlier addresses of customers: 0 to add, 0 to change, 0 stay as they are',
      'Notes about deleted customers: 0 to add, 0 to change, 0 stay as they are',
    ]);
    expect(now.saved).toEqual([]);

    await press(RESTORE);
    const done = await screen.findByText(DONE);
    expect(document.activeElement).toBe(done.parentElement);
    expect(now.records).toEqual(before.records);
    expect(onRestored).toHaveBeenCalledExactlyOnceWith(details);
    expect(screen.queryByRole('button', { name: RESTORE })).toBeNull();
    expect(screen.queryByRole('region', { name: 'What will change' })).toBeNull();
  });

  it('Cancel changes nothing', async () => {
    putCustomer(before.records, 'ana');
    const { now, onRestored } = open();
    await choose();
    await summary();
    await press('Cancel');
    expect(screen.queryByRole('region', { name: 'What will change' })).toBeNull();
    expect(now.saved).toEqual([]);
    expect(onRestored).not.toHaveBeenCalled();
  });

  it('offers nothing when everything is already here', async () => {
    putCustomer(before.records, 'ana');
    const { now } = open();
    putCustomer(now.records, 'ana');
    await choose();
    await summary();
    expect(screen.getByRole('status').textContent).toBe(
      'Everything in this backup is already here. There is nothing to restore.',
    );
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('shows the progress, and a double press restores once', async () => {
    putCustomer(before.records, 'ana');
    const { now } = open();
    await choose();
    await summary();
    const release = holdBack(now, isChange);
    await userEvent.dblClick(screen.getByRole('button', { name: RESTORE }));
    expect(screen.getByRole('status').textContent).toBe(
      'Restoring… 0 of 2 records are done. Keep this page open.',
    );
    expect(screen.getByRole('button', { name: RESTORE }).ariaDisabled).toBe('true');
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Cancel' }).disabled).toBe(true);
    expect(input().disabled).toBe(true);
    release();
    await screen.findByText(DONE);
    expect(now.saved).toHaveLength(2);
    expect(input().disabled).toBe(false);
  });
});

describe('EC-035 AC-6: refuses', () => {
  it.each([
    ['Hello', /^This is not a backup of the Email Console\./],
    ['{"app":"email-console","formatVersion":2}', /^This backup was made with a newer version/],
    ['{"app":"email-console",', /^This backup is damaged or was changed/],
  ])('the file %s', async (text, message) => {
    const { now } = open();
    await choose(text);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(message);
    expect(alert.textContent).toMatch(/Nothing was changed\.$/);
    expect(now.steps).toEqual([]);
    // The next file is a good one.
    await choose();
    await summary();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('chooses no file, and can choose the same one again', async () => {
    const { now } = open();
    await choose('Hello');
    await screen.findByRole('alert');
    await userEvent.click(input());
    expect(input().value).toBe('');
    fireEvent.change(input(), { target: { files: [] } });
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(now.steps).toEqual([]);
  });
});

describe('EC-035 AC-7: when it stops', () => {
  it('says so while comparing, and nothing changed', async () => {
    const { now } = open();
    now.stepsLeft = 3;
    await choose();
    expect((await screen.findByRole('alert')).textContent).toContain('internet connection');
    expect(
      screen.getByText(/^The backup could not be compared .+ Nothing was changed\.$/),
    ).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'What will change' })).toBeNull();
  });

  it('explains it, and the same file restores the rest', async () => {
    putCustomer(before.records, 'ana');
    const { now, onRestored } = open();
    await choose();
    await summary();
    now.problem = fakeError('resource-exhausted');
    now.after = () => {
      throw now.problem;
    };
    await press(RESTORE);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('free limit');
    expect(document.activeElement).toBe(alert.parentElement);
    expect(screen.getByText(/^The restore stopped before the end\./)).toBeTruthy();
    expect(onRestored).toHaveBeenCalledExactlyOnceWith(undefined);

    now.after = () => {};
    await choose();
    await summary();
    expect(screen.queryByText(/^The restore stopped/)).toBeNull();
    await press(RESTORE);
    await screen.findByText(DONE);
    expect(now.records).toEqual(before.records);
  });
});

describe('EC-035: leaving', () => {
  it('asks while it restores, and stops when she leaves', async () => {
    putCustomer(before.records, 'ana');
    const { now, unmount, onRestored } = open();
    await choose();
    await summary();
    const release = holdBack(now, isChange);
    await press(RESTORE);
    const leave = () => userEvent.click(screen.getByRole('link', { name: 'Customers' }));
    await leave();
    const question = () => screen.queryByRole('dialog', { name: 'Stop restoring?' });
    expect(question()!.textContent).toContain('Your backup is not completely restored yet.');
    await press('Keep restoring');
    expect(question()).toBeNull();
    await leave();
    await press('Stop and leave');
    await waitFor(() => expect(window.location.hash).toBe('#/customers'));
    unmount();
    release();
    await new Promise((resolve) => setTimeout(resolve, 20));
    // Only the step that had begun.
    expect(now.saved).toHaveLength(1);
    expect(onRestored).not.toHaveBeenCalled();
  });

  it('stops comparing without a question', async () => {
    const { now, unmount } = open();
    const release = holdBack(now, () => true);
    await choose();
    expect(screen.getByRole('status').textContent).toBe(CHECKING);
    unmount();
    const { length } = now.steps;
    release();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(now.steps).toHaveLength(length);
  });
});

describe('EC-035: what she must know before', () => {
  const none: Tally = { add: 0, change: 0, same: 0 };
  const some: RestoreSummary = {
    madeAt: new Date(2026, 0, 5, 9),
    tallies: {
      ...{ customers: none, groups: none, templates: none, settings: none, blocks: none },
      ...{ campaigns: none, recipients: none, links: none, moved: none },
      ...{ pictures: none, erasures: none },
    },
    ...{ writes: 1, current: 'newer', renamedGroups: [], keptGroups: [], drafts: [] },
    ...{ cancelled: [], finished: [], withoutRecipients: [], canPause: false, twice: 0 },
    ...{ leftOut: 0, withoutPictures: [] },
  };
  const show = (change: Partial<RestoreSummary> = {}) =>
    render(<ShownSummary summary={{ ...some, ...change }} />).container;
  const warnings = (container: HTMLElement) =>
    [...container.querySelectorAll('.warning')].map(({ textContent }) => textContent);

  it('says when the backup was made, and has no warnings without a reason', () => {
    const container = show();
    expect(screen.getByText(/^This backup was made on January 5, 2026 at 9:00/)).toBeTruthy();
    expect(warnings(container)).toEqual([]);
    expect(screen.getAllByRole('list')).toHaveLength(1);
    expect(container.textContent).not.toMatch(/24 hours|daily limit/);
  });

  it.each([
    ['empty', 'There are no customers here now.'],
    ['nothing-newer', 'There is nobody here now whom this backup does not know.'],
  ] as const)('warns about lost unsubscribes (%s)', (current, start) => {
    const [warning] = warnings(show({ current }));
    expect(warning).toContain(`${start} If your data was lost,`);
    expect(warning).toContain('cannot know who unsubscribed after January 5, 2026');
    // EC-046: the app knows nothing about deletions after the backup either.
    expect(warning).toMatch(
      /It also cannot know which customers you deleted after that\. .+ delete them again\.$/,
    );
    expect(screen.queryByText(/24 hours/)).toBeNull();
    cleanup();
    show({ current, canPause: true });
    expect(screen.getByText(/pause once for up to 24 hours/)).toBeTruthy();
  });

  it('says how many customers will be there twice', () => {
    expect(warnings(show({ twice: 2 }))).toEqual([
      'Customers who will be there twice, because their address changed at some time: 2. Do not delete the old address for now, because that would also remove the customer from your earlier campaigns.',
    ]);
  });

  it.each([
    [1, '1 deleted customer is left out.'],
    [2, '2 deleted customers are left out.'],
    [1200, '1,200 deleted customers are left out.'],
  ])('EC-046: says how many deleted customers are left out (%i)', (leftOut, start) => {
    const end = ' If you deleted somebody by mistake, add her again by hand.';
    const container = show({ leftOut });
    expect(screen.getByText(/left out/).textContent).toBe(start + end);
    expect(warnings(container)).toEqual([]);
    cleanup();
    // It is also true when nothing is left to restore.
    show({ leftOut, writes: 0 });
    expect(screen.getByText(/left out/).textContent).toBe(start + end);
    expect(screen.getByRole('status').textContent).toBe(
      'Everything else in this backup is already here. There is nothing to restore.',
    );
  });

  it('EC-046: says nothing about deleted customers when none is left out', () => {
    expect(show().textContent).not.toContain('left out');
  });

  it('says what stays different also when there is nothing to restore', () => {
    const container = show({ writes: 0, twice: 1, keptLimit: 50, keptGroups: ['Best'] });
    expect(screen.getByRole('status').textContent).toMatch(/There is nothing to restore\.$/);
    expect(screen.getByText(/It will be 50, because a restore never raises it/)).toBeTruthy();
    expect(screen.getByRole('list', { name: 'Groups that keep their name' })).toBeTruthy();
    expect(warnings(container)).toEqual([expect.stringContaining('at some time: 1.')]);
    // Nothing is replaced and nothing comes back.
    expect(container.textContent).not.toMatch(/replace the ones|comes? back/);
  });

  it('AC-7: says how long it takes when it is more than the free limit of a day', () => {
    expect(warnings(show({ writes: 20_000 }))).toEqual([]);
    cleanup();
    expect(warnings(show({ writes: 40_001 }))).toEqual([
      'This restore must save 40,001 records, but the free limit is 20,000 a day. So it stops when the limit is reached, and nothing is charged. Choose the same file again the next day to continue. It takes at least 3 days.',
    ]);
  });

  it('says which daily limit stays', () => {
    show({ keptLimit: 50 });
    expect(
      screen.getByText(/^The daily limit in the backup is higher\. It will be 50,/),
    ).toBeTruthy();
  });

  it('names everything that comes back differently', async () => {
    const { records } = before;
    records.set('groups/a', { name: 'Loyal' });
    records.set('groups/b', { name: 'Summer' });
    records.set('templates/a', fakeTemplate('Spring'));
    records.set('templates/a/pictures/1', fakePicture());
    records.set('campaigns/a', fakeDraft('Draft'));
    records.set('campaigns/b', fakeCampaign('Going', 'running', { pictureCount: 2 }));
    records.set('campaigns/b/pictures/1', fakePicture());
    const counts = fakeCounts(1, { sent: 1 });
    records.set('campaigns/c', fakeCampaign('Old', 'finished', { counts }));
    const { now } = open();
    now.records.set('groups/x', { name: 'Loyal' });
    now.records.set('groups/b', { name: 'Best' });
    now.records.set('groups/y', { name: 'Summer' });
    now.records.set(`suppressions/${fakeId('ana')}`, { bouncedAt: new Date() });
    await choose();
    const names = within(await summary())
      .getAllByRole('list')
      .slice(1)
      .map((list) => [
        list.getAttribute('aria-label'),
        ...[...list.children].map(({ textContent }) => textContent),
      ]);
    expect(names).toEqual([
      ['Groups with a new name', '“Loyal” comes back as “Loyal (2)”'],
      ['Groups that keep their name', 'Best'],
      ['Drafts', 'Draft'],
      ['Cancelled campaigns', 'Going'],
      ['Campaigns without recipients', 'Going', 'Old'],
      ['Campaigns without pictures', 'Going'],
    ]);
    const texts = [...document.querySelectorAll('.warning')].map(({ textContent }) => textContent);
    expect(texts).toEqual([expect.stringContaining('delete that draft')]);
  });
});
