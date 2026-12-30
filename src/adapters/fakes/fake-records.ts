/** Made-up records as the app saves them, for tests of backups. */
import { createHash } from 'node:crypto';
import { makeBackup } from '../../modules/backup/backup.ts';
import type { FakeBackups } from './fake-backups.ts';
import { FakeClock } from './fake-clock.ts';

type Fields = Record<string, unknown>;

export const hashOf = (text: string): string => createHash('sha256').update(text).digest('hex');
/** Such as "ana", for the address ana@example.com. */
export const fakeId = (name: string): string => hashOf(`${name}@example.com`);
export const fakeCode = (name: string): string => hashOf(`code ${name}`).slice(0, 32);
export const FAKE_DATE = new Date('2026-01-02T10:00:00.123Z');

export const fakeCustomer = (name: string, change: Fields = {}): Fields => ({
  email: `${name}@example.com`,
  firstName: name.toUpperCase(),
  lastName: 'Example',
  firstNameLower: name,
  lastNameLower: 'example',
  linkCode: fakeCode(name),
  createdAt: FAKE_DATE,
  ...change,
});

export const fakeTemplate = (name: string, change: Fields = {}): Fields => ({
  ...{ name, subject: 'Hello', heading: '', text: 'Hi', buttonLabel: '', buttonUrl: '' },
  fallbacks: { firstName: 'there', lastName: '', fullName: 'there' },
  updatedAt: FAKE_DATE,
  ...change,
});

export const fakeDraft = (name: string, change: Fields = {}): Fields => ({
  ...{ name, status: 'draft', templateId: 'spring', createdBy: 'owner@example.com' },
  audience: {
    ...{ everyone: true, groupIds: [], customerIds: [], linkCodes: [] },
    excludedGroupIds: [],
  },
  createdAt: FAKE_DATE,
  ...change,
});

export const fakeCounts = (total: number, change: Fields = {}): Fields => ({
  ...{ total, sent: 0, failed: 0, uncertain: 0, skipped: 0 },
  ...change,
});

/** A campaign that was confirmed. */
export const fakeCampaign = (name: string, status: string, change: Fields = {}): Fields => ({
  ...fakeDraft(name),
  ...{ status, attemptId: 'a'.repeat(32), pictureCount: 0, confirmedBy: 'helper@example.com' },
  template: fakeTemplate(name),
  details: { name: 'Sunny Shop', address: '1 Main Street', email: '', phone: '555' },
  counts: fakeCounts(2),
  confirmedAt: FAKE_DATE,
  ...change,
});

export const fakeRecipient = (name: string, status: string, change: Fields = {}): Fields => ({
  ...{ email: `${name}@example.com`, firstName: name, lastName: '', linkCode: fakeCode(name) },
  ...{ status, attempts: 1, attemptId: 'a'.repeat(32) },
  ...change,
});

/** A very small JPEG. Tests tell two of them apart by their last byte. */
export const fakePicture = (content = 1, change: Fields = {}): Fields => ({
  ...{ data: new Uint8Array([0xff, 0xd8, 0xff, content]), type: 'image/jpeg' },
  ...{ width: 1000, height: 750, alt: `Picture ${content}`, position: 'above' },
  ...change,
});

/** Saves a customer together with her link, as the app does. */
export function putCustomer(records: FakeBackups['records'], name: string, change: Fields = {}) {
  const customer = fakeCustomer(name, change);
  records.set(`customers/${fakeId(name)}`, customer);
  const link = `unsubscribeLinks/${customer['linkCode'] as string}`;
  const before = (records.get(link)?.['customerIds'] ?? []) as string[];
  records.set(link, { customerIds: [...new Set([...before, fakeId(name)])] });
}

/** The text of a backup file of these records. */
export async function fakeBackupFile(backups: FakeBackups): Promise<string> {
  const result = await makeBackup({ backups, clock: new FakeClock() }, () => true);
  if (result.status !== 'ready') throw new Error(`The backup is "${result.status}".`);
  return result.parts.join('');
}
