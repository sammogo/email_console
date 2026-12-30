import { describe, expect, it } from 'vitest';
import {
  FAKE_DATE,
  fakeCampaign,
  fakeCode,
  fakeCounts,
  fakeCustomer,
  fakeDraft,
  fakeId,
  fakeRecipient,
  fakeTemplate,
} from '../../adapters/fakes/fake-records.ts';
import type { BackupKind } from './backup.ts';
import { isRecordOf } from './record-checks.ts';

type Fields = Record<string, unknown>;
const ID = fakeId('ana');
const CODE = fakeCode('ana');
const long = (length: number) => 'a'.repeat(length);

/** A field that is undefined here is missing. */
const without = (data: Fields): Fields =>
  Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined));
const preparing = (change: Fields = {}) =>
  fakeDraft('May', {
    ...{ status: 'preparing', attemptId: 'a'.repeat(32), progressAt: FAKE_DATE },
    ...change,
  });
const audience = (change: Fields) => ({
  audience: { ...(fakeDraft('May')['audience'] as Fields), ...change },
});
const erased = { email: '', firstName: '', lastName: '', isErased: true };
const details = { name: 'Sunny Shop', address: '1 Main Street', email: '', phone: '' };

const VALID: [BackupKind, string, Fields][] = [
  ['customers', `customers/${ID}`, fakeCustomer('ana')],
  ['groups', 'groups/loyal', { name: 'Loyal' }],
  ['templates', 'templates/spring', fakeTemplate('Spring')],
  ['templatePictures', 'templates/spring/pictures/1', {}],
  ['campaigns', 'campaigns/may', fakeCampaign('May', 'running')],
  ['campaignRecipients', `campaigns/may/recipients/${ID}`, fakeRecipient('ana', 'sent')],
  ['campaignPictures', 'campaigns/may/pictures/3', {}],
  ['settings', 'settings/business', details],
  ['suppressions', `suppressions/${ID}`, { bouncedAt: FAKE_DATE }],
  ['unsubscribeLinks', `unsubscribeLinks/${CODE}`, { customerIds: [ID] }],
  ['unsubscribes', `unsubscribes/${CODE}`, { at: FAKE_DATE, applied: true }],
  ['movedAddresses', `movedAddresses/${ID}`, { linkCode: CODE }],
  ['erasures', `erasures/${CODE}`, { customerId: ID, requestedAt: FAKE_DATE, done: false }],
];
const pathOf = (kind: BackupKind) => VALID.find((one) => one[0] === kind)![1];
const accepts = (kind: BackupKind, data: Fields, path = pathOf(kind)) =>
  isRecordOf(kind, { path, data: without(data) });

describe('EC-035 AC-6: paths', () => {
  it.each(VALID)('accepts one of the %s', (kind, path, data) => {
    expect(isRecordOf(kind, { path, data })).toBe(true);
  });

  it.each(VALID)('refuses one of the %s at another path', (kind, path, data) => {
    const name = path.split('/')[0]!;
    const wrong = [
      ...['allowedUsers/me@example.com', 'senders/one', 'settings/sender', 'worker/state'],
      ...[`${path}/more`, `x${path}`, `${name}/`, `${name}/a.b`, `${path}\n`, name],
    ];
    expect(wrong.filter((one) => isRecordOf(kind, { path: one, data }))).toEqual([]);
  });

  it.each([
    ['campaignPictures', 'campaigns/may/pictures/4'],
    ['templatePictures', 'templates/spring/pictures/0'],
    ['groups', `groups/${long(101)}`],
    ['settings', 'settings/sending'],
  ] as const)('refuses one of the %s at %s', (kind, path) => {
    const data = VALID.find((one) => one[0] === kind)![2];
    expect(isRecordOf(kind, { path, data })).toBe(false);
  });
});

describe('EC-035 AC-6: fields', () => {
  it.each(VALID.filter(([kind]) => !kind.endsWith('Pictures')))(
    'refuses one of the %s with one field more or less',
    (kind, path, data) => {
      expect(isRecordOf(kind, { path, data: { ...data, note: 'x' } })).toBe(false);
      for (const name of Object.keys(data)) {
        // The only field of this entry. Without any reason, it is damaged.
        const { [name]: _missing, ...others } = data;
        expect(isRecordOf(kind, { path, data: others }), name).toBe(false);
      }
    },
  );

  it.each<[BackupKind, Fields]>([
    ['customers', fakeCustomer('ana', { groupIds: ['loyal'], neutralGreeting: true })],
    ['customers', fakeCustomer('ana', { firstName: long(100), firstNameLower: long(200) })],
    ['groups', { name: long(60) }],
    ['templates', fakeTemplate('May', { buttonLabel: 'Go', buttonUrl: 'https://example.com' })],
    ['templates', fakeTemplate(long(100), { subject: long(150), text: long(10_000) })],
    ['campaigns', fakeDraft('May')],
    ['campaigns', fakeDraft('', audience({ customerIds: [ID], linkCodes: [CODE] }))],
    ['campaigns', preparing()],
    ['campaigns', preparing({ status: 'cancelled', progressAt: undefined, counts: fakeCounts(0) })],
    ['campaigns', fakeCampaign('May', 'cancelled', { problem: null, pictureCount: 3 })],
    ['campaigns', fakeCampaign('May', 'paused', { problem: 'damaged-pictures' })],
    [
      'campaigns',
      fakeCampaign('May', 'finished', {
        ...{ counts: fakeCounts(4, { sent: 1, failed: 1, uncertain: 1, skipped: 1 }) },
        finishedAt: FAKE_DATE,
      }),
    ],
    ['campaigns', fakeCampaign('May', 'finished', { counts: fakeCounts(1, { sent: 1 }) })],
    ['campaignRecipients', fakeRecipient('ana', 'waiting', { neutralGreeting: true })],
    ['campaignRecipients', fakeRecipient('ana', 'failed', { reason: 'x', sendingAt: FAKE_DATE })],
    ['campaignRecipients', fakeRecipient('ana', 'sent', erased)],
    ['suppressions', { unsubscribedAt: FAKE_DATE, unsubscribedVia: 'import' }],
    [
      'erasures',
      {
        ...{ customerId: ID, requestedAt: FAKE_DATE, done: true },
        ...{ after: 'x', isListed: true, left: ['x'] },
      },
    ],
  ])('accepts one of the %s: %j', (kind, data) => {
    expect(accepts(kind, data)).toBe(true);
  });

  it.each(['waiting', 'sending', 'sent', 'failed', 'uncertain', 'skipped', 'cancelled'])(
    'accepts a recipient that is "%s"',
    (status) => {
      expect(accepts('campaignRecipients', fakeRecipient('ana', status))).toBe(true);
    },
  );

  it.each<[BackupKind, Fields]>([
    ['customers', fakeCustomer('ana', { email: 'ana' })],
    ['customers', fakeCustomer('ana', { email: 5 })],
    ['customers', fakeCustomer('ana', { firstName: long(101) })],
    ['customers', fakeCustomer('ana', { firstNameLower: long(201) })],
    ['customers', fakeCustomer('ana', { lastName: null })],
    ['customers', fakeCustomer('ana', { linkCode: 'AB' })],
    ['customers', fakeCustomer('ana', { linkCode: 5 })],
    ['customers', fakeCustomer('ana', { createdAt: '2026-01-05' })],
    ['customers', fakeCustomer('ana', { groupIds: 'loyal' })],
    ['customers', fakeCustomer('ana', { groupIds: ['a/b'] })],
    ['customers', fakeCustomer('ana', { neutralGreeting: false })],
    ['groups', { name: '' }],
    ['groups', { name: long(61) }],
    ['templates', fakeTemplate('')],
    ['templates', fakeTemplate(long(101))],
    ['templates', fakeTemplate('May', { text: long(10_001) })],
    ['templates', fakeTemplate('May', { fallbacks: { firstName: '' } })],
    ['templates', fakeTemplate('May', { fallbacks: null })],
    ['templates', fakeTemplate('May', { buttonLabel: 'Go' })],
    ['templates', fakeTemplate('May', { buttonUrl: 'https://example.com' })],
    ['templates', fakeTemplate('May', { buttonLabel: 'Go', buttonUrl: 'javascript:alert(1)' })],
    ['campaigns', fakeDraft('May', { status: 'sent' })],
    ['campaigns', fakeDraft('May', { status: 'toString' })],
    ['campaigns', fakeDraft('May', { status: 5 })],
    ['campaigns', fakeDraft('May', { status: undefined })],
    ['campaigns', fakeDraft('May', { status: 'running' })],
    ['campaigns', fakeDraft('May', { createdBy: '' })],
    ['campaigns', fakeDraft('May', audience({ customerIds: [ID] }))],
    ['campaigns', fakeDraft('May', audience({ customerIds: ['ana'], linkCodes: [CODE] }))],
    ['campaigns', fakeDraft('May', audience({ everyone: 'yes' }))],
    [
      'campaigns',
      fakeDraft(
        'May',
        audience({
          customerIds: Array.from({ length: 1501 }, () => ID),
          linkCodes: Array.from({ length: 1501 }, () => CODE),
        }),
      ),
    ],
    ['campaigns', preparing({ progressAt: undefined })],
    ['campaigns', preparing({ attemptId: 'a' })],
    ['campaigns', preparing({ status: 'cancelled', counts: fakeCounts(0) })],
    ['campaigns', fakeCampaign('May', 'running', { counts: fakeCounts(2, { sent: 3 }) })],
    ['campaigns', fakeCampaign('May', 'running', { counts: fakeCounts(2, { sent: -1 }) })],
    ['campaigns', fakeCampaign('May', 'running', { counts: fakeCounts(2.5) })],
    ['campaigns', fakeCampaign('May', 'running', { finishedAt: FAKE_DATE })],
    ['campaigns', fakeCampaign('May', 'running', { problem: 'other' })],
    ['campaigns', fakeCampaign('May', 'running', { pictureCount: 4 })],
    ['campaigns', fakeCampaign('May', 'running', { pictureCount: '1' })],
    ['campaigns', fakeCampaign('May', 'finished')],
    ['campaigns', fakeCampaign('May', 'finished', { counts: fakeCounts(0) })],
    ['campaigns', fakeCampaign('May', 'finished', { counts: 'many' })],
    ['campaignRecipients', fakeRecipient('ana', 'other')],
    ['campaignRecipients', fakeRecipient('ana', 'sent', { email: '' })],
    ['campaignRecipients', fakeRecipient('ana', 'sent', { isErased: true })],
    ['campaignRecipients', fakeRecipient('ana', 'sent', { reason: '' })],
    ['campaignRecipients', fakeRecipient('ana', 'sent', { attempts: -1 })],
    ['campaignRecipients', fakeRecipient('ana', 'sent', { senderId: 'one' })],
    ['settings', { ...details, name: long(101) }],
    ['suppressions', {}],
    ['suppressions', { unsubscribedAt: FAKE_DATE, unsubscribedVia: 'other' }],
    ['suppressions', { unsubscribedAt: '2026-01-05', unsubscribedVia: 'owner' }],
    ['unsubscribeLinks', { customerIds: [] }],
    ['unsubscribeLinks', { customerIds: ['ana'] }],
    ['unsubscribes', { at: FAKE_DATE, applied: 'yes' }],
    ['movedAddresses', { linkCode: ID.slice(0, 31) }],
    ['erasures', { customerId: 'ana', requestedAt: FAKE_DATE, done: false }],
  ])('refuses one of the %s: %j', (kind, data) => {
    expect(accepts(kind, data)).toBe(false);
  });

  it.each([
    [1, true],
    [400, true],
    [401, false],
    [0, false],
    ['100', false],
  ])('a daily limit of %j: %s', (dailyLimit, expected) => {
    expect(accepts('settings', { dailyLimit }, 'settings/sending')).toBe(expected);
    // The fields must be those of this setting.
    expect(accepts('settings', { dailyLimit }, 'settings/business')).toBe(false);
  });

  it.each([undefined, null, 'text', [], FAKE_DATE])('refuses %j instead of fields', (data) => {
    for (const [kind, path] of VALID.filter(([one]) => !one.endsWith('Pictures'))) {
      expect(isRecordOf(kind, { path, data: data as unknown as Fields }), kind).toBe(false);
    }
  });
});
