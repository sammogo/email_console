import { createHash } from 'node:crypto';
import type { Page } from '@playwright/test';
import { FIRESTORE, PROJECT_ID } from '../support/emulators.ts';
import {
  expectOnlyConnectionCheck,
  hold,
  pressWithKeyboard,
  READING,
  SAVING,
} from './support/slow.ts';
import { expect, test } from './support/test.ts';

const OWNER = 'owner@example.com';
const LOYAL = { id: 'a'.repeat(32), name: 'Loyal customers' };
const SUMMER = { id: 'b'.repeat(32), name: 'Summer guests' };
const ROOT = `projects/${PROJECT_ID}/databases/(default)/documents`;
const DOCUMENTS = `http://${FIRESTORE.host}:${FIRESTORE.port}/v1/${ROOT}`;
const ADMIN = { Authorization: 'Bearer owner' };

interface Seed {
  email: string;
  firstName: string;
  groupIds?: string[];
}
interface Saved {
  fields: {
    email: { stringValue: string };
    groupIds?: { arrayValue: { values?: { stringValue: string }[] } };
  };
}

const text = (stringValue: string) => ({ stringValue });
const idOf = (email: string) => createHash('sha256').update(email).digest('hex');

/** Saves groups and customers directly. The first customer is the newest, so she is listed first. */
const seed = async (groups: { id: string; name: string }[], customers: Seed[]) => {
  const writes = [
    ...groups.map(({ id, name }) => ({
      update: { name: `${ROOT}/groups/${id}`, fields: { name: text(name) } },
    })),
    ...customers.map(({ email, firstName, groupIds }, index) => ({
      update: {
        name: `${ROOT}/customers/${idOf(email)}`,
        fields: {
          email: text(email),
          firstName: text(firstName),
          lastName: text(''),
          firstNameLower: text(firstName.toLowerCase()),
          lastNameLower: text(''),
          linkCode: text(index.toString(16).padStart(32, '0')),
          createdAt: { timestampValue: new Date(Date.UTC(2026, 0, 5) - index).toISOString() },
          ...(groupIds && { groupIds: { arrayValue: { values: groupIds.map(text) } } }),
        },
      },
    })),
  ];
  const response = await fetch(`${DOCUMENTS}:commit`, {
    method: 'POST',
    headers: ADMIN,
    body: JSON.stringify({ writes }),
  });
  expect(response.status).toBe(200);
};
const NAMES = ['Ana', 'Mia', 'Zoë', 'Eva', 'Lea'];
const emailOf = (name: string) => `${name.normalize('NFD').replace(/\W/g, '')}@example.com`;
const five = (groupsOf: Record<string, string[]> = {}): Seed[] =>
  NAMES.map((firstName) => ({
    email: emailOf(firstName).toLowerCase(),
    firstName,
    ...(groupsOf[firstName] && { groupIds: groupsOf[firstName] }),
  }));

/** Reads the database itself: the group IDs of each customer, by address. */
const memberships = async () => {
  const documents: Saved[] = [];
  let next = '';
  do {
    const address = `${DOCUMENTS}/customers?pageSize=100&pageToken=${encodeURIComponent(next)}`;
    const response = await fetch(address, { headers: ADMIN });
    expect(response.status).toBe(200);
    const part = (await response.json()) as { documents?: Saved[]; nextPageToken?: string };
    documents.push(...(part.documents ?? []));
    next = part.nextPageToken ?? '';
  } while (next);
  return Object.fromEntries(
    documents.map(({ fields }) => [
      fields.email.stringValue,
      (fields.groupIds?.arrayValue.values ?? []).map(({ stringValue }) => stringValue),
    ]),
  );
};
const membersOf = async (id: string) =>
  Object.values(await memberships()).filter((ids) => ids.includes(id)).length;
const removeSaved = async (path: string) => {
  const response = await fetch(`${DOCUMENTS}/${path}`, { method: 'DELETE', headers: ADMIN });
  expect(response.status).toBe(200);
};

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const rows = (page: Page) => page.getByRole('list', { name: 'Customers' }).getByRole('listitem');
const groupRows = (page: Page) => page.getByRole('list', { name: 'Groups' }).getByRole('listitem');
const box = (page: Page, name: string) =>
  page.getByRole('checkbox', { name: new RegExp(`^Select ${name} `) });
const section = (page: Page) => page.getByRole('region', { name: 'Selected customers' });
const selected = (page: Page) => section(page).getByText(/selected$/);
const result = (page: Page) => section(page).getByRole('status');
const problem = (page: Page) => section(page).getByRole('alert');
const groupChoice = (page: Page) => section(page).getByRole('combobox', { name: 'Group' });
const menu = (page: Page, name: string) =>
  page.getByRole('navigation').getByRole('link', { name, exact: true }).click();
const signIn = async (page: Page, address: string) => {
  await page.goto(address);
  await page.getByLabel('Email address').fill(OWNER);
  await button(page, 'Sign in for testing').click();
  await expect(rows(page).first()).toBeVisible();
};

test('EC-012 AC-1, AC-3: selects two, searches for a third, and adds all three to a group', async ({
  page,
}) => {
  await seed([SUMMER, LOYAL], five({ Ana: [SUMMER.id] }));
  await signIn(page, '/#/customers');
  await expect(selected(page)).toHaveText('No customers selected');
  await expect(button(page, 'Add to group')).toHaveAttribute('aria-disabled', 'true');
  await expect(button(page, 'Clear selection')).toHaveAttribute('aria-disabled', 'true');

  await box(page, 'Ana').click();
  await box(page, 'Mia').click();
  await expect(selected(page)).toHaveText('2 customers selected');
  await page.getByRole('searchbox').fill('ZOË');
  await button(page, 'Search').click();
  await expect(rows(page)).toHaveText(['Zoëzoe@example.com']);
  await expect(selected(page)).toHaveText('2 customers selected');
  await box(page, 'Zoë').click();
  await expect(selected(page)).toHaveText('3 customers selected');
  await button(page, 'Clear search').click();
  await expect(rows(page)).toHaveCount(5);
  await expect(page.getByRole('checkbox', { checked: true })).toHaveCount(3);

  await groupChoice(page).selectOption(LOYAL.name);
  await button(page, 'Add to group').click();
  await expect(result(page)).toHaveText('3 customers were added to Loyal customers.');
  await expect(selected(page)).toHaveText('No customers selected');
  expect(await memberships()).toEqual({
    'ana@example.com': [SUMMER.id, LOYAL.id],
    'mia@example.com': [LOYAL.id],
    'zoe@example.com': [LOYAL.id],
    'eva@example.com': [],
    'lea@example.com': [],
  });

  // Leaving the page clears the selection.
  await box(page, 'Eva').click();
  await expect(selected(page)).toHaveText('1 customer selected');
  await menu(page, 'Groups');
  await expect(groupRows(page)).toHaveText([
    'Loyal customers3 customers',
    'Summer guests1 customer',
  ]);
  await page.goBack();
  await expect(rows(page)).toHaveCount(5);
  await expect(selected(page)).toHaveText('No customers selected');
  await expect(page.getByRole('checkbox', { checked: true })).toHaveCount(0);

  await menu(page, 'Groups');
  await groupRows(page).getByRole('link', { name: LOYAL.name }).click();
  await expect(page.getByText('3 customers', { exact: true })).toBeVisible();
  await expect(rows(page)).toHaveCount(3);
});

test('EC-012 AC-2: removes two of three with the keyboard, and all customers still exist', async ({
  page,
}) => {
  const both = [LOYAL.id, SUMMER.id];
  await seed([LOYAL, SUMMER], five({ Ana: both, Mia: both, Zoë: both }));
  await signIn(page, `/#/groups/${LOYAL.id}`);
  await expect(page.getByText('3 customers', { exact: true })).toBeVisible();
  await expect(button(page, 'Remove from group')).toHaveAttribute('aria-disabled', 'true');

  // From the button above the list, Tab reaches each checkbox and then the link next to it.
  await button(page, 'Select all shown').focus();
  await page.keyboard.press('Tab');
  await expect(rows(page).nth(0).getByRole('checkbox')).toBeFocused();
  await page.keyboard.press('Space');
  await page.keyboard.press('Tab');
  await expect(rows(page).nth(0).getByRole('link')).toBeFocused();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Space');
  await expect(selected(page)).toHaveText('2 customers selected');
  const [first, second, stays] = await rows(page).getByRole('link').allInnerTexts();
  await button(page, 'Remove from group').focus();
  await page.keyboard.press('Enter');

  await expect(result(page)).toHaveText('2 customers were removed from Loyal customers.');
  await expect(button(page, 'Remove from group')).toBeFocused();
  await expect(page.getByText('1 customer', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByText('1 customer', { exact: true })).toBeVisible();
  expect(await rows(page).getByRole('link').allInnerTexts()).toEqual([stays]);

  const after = await memberships();
  expect(Object.keys(after)).toHaveLength(5);
  const groupsOf = (row: string | undefined) => after[row!.split('\n').at(-1)!];
  expect(groupsOf(first)).toEqual([SUMMER.id]);
  expect(groupsOf(second)).toEqual([SUMMER.id]);
  expect(groupsOf(stays)).toEqual(both);
  await menu(page, 'Customers');
  await expect(page.getByText('5 customers', { exact: true })).toBeVisible();
});

test('EC-012: a customer and then the group are deleted in a second window', async ({
  page,
  context,
}) => {
  await seed([LOYAL, SUMMER], five());
  await signIn(page, '/#/customers');
  await button(page, 'Select all shown').click();
  await expect(selected(page)).toHaveText('5 customers selected');
  await groupChoice(page).selectOption(LOYAL.name);

  const other = await context.newPage();
  await other.goto(`/#/customers/${idOf('mia@example.com')}/edit`);
  await button(other, 'Delete customer').click();
  await other.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(other.getByRole('heading', { level: 1 })).toHaveText('Customers');

  await button(page, 'Add to group').click();
  await expect(result(page)).toHaveText('4 customers were added to Loyal customers.');
  await expect(problem(page)).toContainText('1 customer was skipped');
  await expect(problem(page)).toContainText('mia@example.com');
  const saved = await memberships();
  expect(Object.keys(saved)).toHaveLength(4);
  expect(Object.values(saved)).toEqual(Array(4).fill([LOYAL.id]));

  await box(page, 'Ana').click();
  await groupChoice(page).selectOption(SUMMER.name);
  await other.goto(`/#/groups/${SUMMER.id}`);
  await button(other, 'Delete group').click();
  await other.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(groupRows(other)).toHaveText(['Loyal customers4 customers']);
  await button(page, 'Add to group').click();
  await expect(problem(page)).toContainText('The group Summer guests was deleted');
  await expect(selected(page)).toHaveText('1 customer selected');
  expect(await membersOf(SUMMER.id)).toBe(0);

  // The same on the page of a group.
  await page.goto(`/#/groups/${LOYAL.id}`);
  await expect(rows(page)).toHaveCount(4);
  await button(page, 'Select all shown').click();
  await removeSaved(`groups/${LOYAL.id}`);
  await button(page, 'Remove from group').click();
  await expect(problem(page)).toContainText('The group Loyal customers was deleted');
  expect(Object.keys(await memberships())).toHaveLength(4);
});

test('EC-012: a connection lost in the second step keeps the rest selected, and trying again works', async ({
  page,
  outsideRequests,
}) => {
  test.setTimeout(120_000);
  const customers = Array.from({ length: 260 }, (_, number) => ({
    email: `c${number}@example.com`,
    firstName: `C${number}`,
  }));
  await seed([LOYAL], customers);
  await signIn(page, '/#/customers');
  await button(page, 'Select all shown').click();
  await expect(selected(page)).toHaveText('50 customers selected');
  await button(page, 'Select all customers').click();
  await expect(selected(page)).toHaveText('260 customers selected');
  await groupChoice(page).selectOption(LOYAL.name);

  let commits = 0;
  await page.route(/documents:commit/, async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    commits += 1;
    if (commits > 2) return route.abort('internetdisconnected');
    if (commits === 2) return route.continue();
    // The first step is saved, but its reply is lost. The library then tries it again.
    await route.fetch();
    await route.abort('connectionreset');
  });
  await button(page, 'Add to group').dblclick();
  await expect(result(page)).toHaveText('Saving… Keep this page open.');
  await expect(problem(page)).toContainText('internet connection', { timeout: 80_000 });
  await expect(result(page)).toContainText('249 customers were added to Loyal customers.');
  await expect(result(page)).toContainText('Still selected: 11 customers.');
  await expect(selected(page)).toHaveText('11 customers selected');
  expect(Object.keys(await memberships())).toHaveLength(260);
  expect(await membersOf(LOYAL.id)).toBe(249);

  await page.unroute(/documents:commit/);
  await button(page, 'Add to group').click();
  await expect(result(page)).toHaveText('11 customers were added to Loyal customers.', {
    timeout: 40_000,
  });
  await expect(problem(page)).toHaveCount(0);
  await expect(selected(page)).toHaveText('No customers selected');
  expect(Object.values(await memberships())).toEqual(Array(260).fill([LOYAL.id]));

  // The Firestore library itself asks for this picture after a lost connection. It stays blocked.
  const others = outsideRequests
    .splice(0)
    .filter((url) => !url.startsWith('https://www.google.com/images/cleardot.gif?'));
  expect(others).toEqual([]);
});

/** 120 customers, so three pages. */
const many = (groupIds?: string[], length = 120): Seed[] =>
  Array.from({ length }, (_, index) => ({
    email: `c${index}@example.com`,
    firstName: `C${index}`,
    ...(groupIds && { groupIds }),
  }));
const total = (page: Page) => page.getByText(/^\d+ customers?$/);
const readingAll = (page: Page) => section(page).getByText(/Selecting all customers…/);

test('EC-021: Customers: "Show more" and "Select all customers" during a slow change of a group', async ({
  page,
}) => {
  await seed([LOYAL], many());
  await signIn(page, '/#/customers');
  await box(page, 'C0').check();
  await box(page, 'C1').check();
  await groupChoice(page).selectOption(LOYAL.name);
  const saving = await hold(page, SAVING);
  await button(page, 'Add to group').click();
  await saving.started();
  await button(page, 'Show more').click();
  await expect(rows(page)).toHaveCount(100);
  await button(page, 'Select all customers').click();
  await expect(selected(page)).toHaveText('120 customers selected');
  expect(await membersOf(LOYAL.id)).toBe(0);
  await saving.finish();
  await expect(result(page)).toHaveText('2 customers were added to Loyal customers.');
  // Those who are done are no longer selected, and all others still are.
  await expect(selected(page)).toHaveText('118 customers selected');
  await expect(box(page, 'C0')).not.toBeChecked();
  await expect(box(page, 'C99')).toBeChecked();
  await expect(rows(page)).toHaveCount(100);
  await expect(total(page)).toHaveText('120 customers');
  expect(await membersOf(LOYAL.id)).toBe(2);

  await button(page, 'Add to group').click();
  await expect(result(page)).toHaveText('118 customers were added to Loyal customers.');
  expect(await membersOf(LOYAL.id)).toBe(120);
});

test('EC-021: Customers: a group change that ends first stops "Select all customers", and the screen says so', async ({
  page,
}) => {
  await seed([LOYAL], many());
  await signIn(page, '/#/customers');
  await box(page, 'C0').check();
  await groupChoice(page).selectOption(LOYAL.name);
  const saving = await hold(page, SAVING);
  await button(page, 'Add to group').click();
  await saving.started();
  const read = await hold(page, READING);
  await button(page, 'Select all customers').click();
  await read.started();
  await expect(readingAll(page)).toBeVisible();
  await saving.finish();
  await expect(result(page)).toHaveText('1 customer was added to Loyal customers.');
  await expect(selected(page)).toHaveText('No customers selected');
  await read.finish();
  await expect(selected(page)).toHaveText('No customers selected');
  await expect(page.getByRole('checkbox', { checked: true })).toHaveCount(0);
  expect(await membersOf(LOYAL.id)).toBe(1);
});

/**
 * All but two are removed. The other list is read before the first of them is out of the group,
 * between the two steps that 298 customers need, or when only the last answer is still missing.
 */
for (const { moment, members, left, inList, shown } of [
  { moment: 'before the first step', members: 120, left: 120, inList: 120, shown: 100 },
  { moment: 'between two steps', members: 300, left: 51, inList: 51, shown: 99 },
  { moment: 'before the last answer', members: 120, left: 2, inList: undefined, shown: undefined },
]) {
  for (const name of ['Select all customers', 'Show more']) {
    test(`EC-021: Group: "${name}" ${moment} of a removal leaves the right number`, async ({
      page,
    }) => {
      await seed([LOYAL], many([LOYAL.id], members));
      await signIn(page, `/#/groups/${LOYAL.id}`);
      await expect(total(page)).toHaveText(`${members} customers`);
      await button(page, 'Select all customers').click();
      await expect(selected(page)).toHaveText(`${members} customers selected`);
      // The first two who are shown stay. A group is not sorted by date.
      const staying = (await rows(page).allInnerTexts()).slice(0, 2);
      await rows(page).nth(0).getByRole('checkbox').uncheck();
      await rows(page).nth(1).getByRole('checkbox').uncheck();
      let firstStepSent = false;
      const isFirstStep = (url: string) => {
        if (moment !== 'between two steps' || firstStepSent) return false;
        firstStepSent = url.includes('documents:commit');
        return true;
      };
      const saving =
        moment === 'before the last answer'
          ? await hold(page, /documents:commit/, 'reply')
          : await hold(page, SAVING, 'request', isFirstStep);
      await button(page, 'Remove from group').click();
      await saving.started();
      expect(await membersOf(LOYAL.id)).toBe(left);
      await button(page, name).click();
      // Before the last answer, the local database gives no list, so only the end is checked.
      if (inList !== undefined) {
        if (name === 'Show more') await expect(rows(page)).toHaveCount(shown);
        else await expect(selected(page)).toHaveText(`${inList} customers selected`);
      }
      await saving.finish();
      await expect(result(page)).toHaveText(
        `${members - 2} customers were removed from Loyal customers.`,
      );
      await expect(total(page)).toHaveText('2 customers');
      await expect(rows(page)).toHaveCount(2);
      expect(await rows(page).allInnerTexts()).toEqual(staying);
      await expect(button(page, 'Show more')).toHaveCount(0);
      await expect(selected(page)).toHaveText(
        // The end of the removal stops a "Select all customers" that is still reading.
        name === 'Show more' || inList === undefined
          ? 'No customers selected'
          : '2 customers selected',
      );
      expect(await membersOf(LOYAL.id)).toBe(2);
      await page.reload();
      await expect(total(page)).toHaveText('2 customers');
    });
  }
}

for (const name of ['Select all customers', 'Show more']) {
  test(`EC-021: Group: a late "${name}" does not bring removed customers back`, async ({
    page,
  }) => {
    await seed([LOYAL], many([LOYAL.id]));
    await signIn(page, `/#/groups/${LOYAL.id}`);
    const address = await rows(page).first().getByRole('link').getAttribute('href');
    const removed = page.locator(`main a[href="${address}"]`);
    await expect(removed).toHaveCount(1);
    await rows(page).first().getByRole('checkbox').check();
    const saving = await hold(page, SAVING);
    await button(page, 'Remove from group').click();
    await saving.started();
    const read = await hold(page, READING);
    await button(page, name).click();
    await read.started();
    await saving.finish();
    await expect(result(page)).toHaveText('1 customer was removed from Loyal customers.');
    await read.finish();
    await expect(selected(page)).toHaveText('No customers selected');
    await expect(total(page)).toHaveText('119 customers');
    await expect(removed).toHaveCount(0);
    await expect(rows(page)).toHaveCount(49);
    expect(await membersOf(LOYAL.id)).toBe(119);
    // Pressing it again works.
    await button(page, 'Show more').click();
    await expect(rows(page)).toHaveCount(99);
    await button(page, 'Show more').click();
    await expect(rows(page)).toHaveCount(119);
    await expect(total(page)).toHaveText('119 customers');
  });
}

for (const [screen, address, label, before] of [
  ['Customers', '/#/customers', 'Add to group', 0],
  ['Group', `/#/groups/${LOYAL.id}`, 'Remove from group', 5],
] as const) {
  for (const end of ['success', 'failure', 'cancelling'] as const) {
    test(`EC-021: ${screen}: the group button waits while all customers are read, and works after ${end}`, async ({
      page,
      outsideRequests,
    }) => {
      test.setTimeout(90_000);
      const members = Object.fromEntries(NAMES.map((name) => [name, [LOYAL.id]]));
      await seed([LOYAL], five(screen === 'Group' ? members : {}));
      await signIn(page, address);
      await box(page, 'Ana').check();
      if (screen === 'Customers') await groupChoice(page).selectOption(LOYAL.name);
      const read = await hold(page, READING);
      await pressWithKeyboard(page, 'Select all customers');
      await read.started();
      await expect(readingAll(page)).toContainText('Please wait, or press “Clear selection”');
      await expect(button(page, label)).toHaveAttribute('aria-disabled', 'true');
      await pressWithKeyboard(page, label);
      await expect(result(page)).toHaveCount(0);
      expect(await membersOf(LOYAL.id)).toBe(before);

      let changed = 5;
      if (end === 'success') {
        await read.finish();
        await expect(selected(page)).toHaveText('5 customers selected');
        await expect(button(page, label)).toBeFocused();
      } else if (end === 'failure') {
        read.fail();
        await expect(problem(page)).toContainText('internet connection', { timeout: 40_000 });
        await expect(selected(page)).toHaveText('1 customer selected');
        await read.repair();
        changed = 1;
      } else {
        await pressWithKeyboard(page, 'Clear selection');
        await box(page, 'Mia').check();
        await box(page, 'Zoë').check();
        await read.finish();
        await expect(selected(page)).toHaveText('2 customers selected');
        changed = 2;
      }
      await expect(readingAll(page)).toHaveCount(0);
      await expect(button(page, label)).toHaveAttribute('aria-disabled', 'false');
      await pressWithKeyboard(page, label);
      await expect(result(page)).toContainText(changed === 1 ? '1 customer was' : `${changed} `);
      await expect(selected(page)).toHaveText('No customers selected');
      expect(await membersOf(LOYAL.id)).toBe(Math.abs(before - changed));
      expectOnlyConnectionCheck(outsideRequests);
    });
  }
}

test('EC-012: a long address and group name fit a narrow phone, and checkboxes are easy to press', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const long = { id: LOYAL.id, name: `<b>${'W'.repeat(57)}` };
  const email = 'a'.repeat(242) + '@example.com';
  await seed([long], [{ email, firstName: 'M'.repeat(100) }]);
  await signIn(page, '/#/customers');
  const area = await rows(page).locator('label').boundingBox();
  expect(area!.width).toBeGreaterThanOrEqual(44);
  expect(area!.height).toBeGreaterThanOrEqual(44);

  await page.addStyleTag({ content: 'html { font-size: 200% }' });
  const expectNoSidewaysScroll = async () => {
    const overflow = await page
      .locator('html')
      .evaluate((element) => element.scrollWidth - element.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  };
  await expectNoSidewaysScroll();
  await page.getByRole('checkbox').click();
  await groupChoice(page).selectOption(long.name);
  await button(page, 'Add to group').click();
  await expect(result(page)).toHaveText(`1 customer was added to ${long.name}.`);
  await expectNoSidewaysScroll();

  await menu(page, 'Groups');
  await groupRows(page).getByRole('link').click();
  await page.getByRole('checkbox').click();
  await expectNoSidewaysScroll();
  // She is deleted meanwhile, so the message has the long address.
  await removeSaved(`customers/${idOf(email)}`);
  await button(page, 'Remove from group').click();
  await expect(problem(page)).toContainText(email);
  await expectNoSidewaysScroll();
});
