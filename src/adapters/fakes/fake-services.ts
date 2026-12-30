import { createHash } from 'node:crypto';
import type { Services } from '../connect.ts';
import { FakeAccess } from './fake-access.ts';
import { FakeBackups } from './fake-backups.ts';
import { FakeBusiness } from './fake-business.ts';
import { FakeCampaigns } from './fake-campaigns.ts';
import { FakeClock } from './fake-clock.ts';
import { FakeCustomers } from './fake-customers.ts';
import { FakeDailyLimit } from './fake-daily-limit.ts';
import { FakeGroups } from './fake-groups.ts';
import { FakePictures } from './fake-pictures.ts';
import { FakeSenders } from './fake-senders.ts';
import { FakeSuppressions } from './fake-suppressions.ts';
import { FakeTemplates } from './fake-templates.ts';
import { FakeTestEmails } from './fake-test-emails.ts';

/** Everything a screen needs, without outside services. The "random" bytes are 1, then 2, and so on. */
export function fakeServices(access = new FakeAccess(['owner@example.com'])) {
  let calls = 0;
  const suppressions = new FakeSuppressions();
  const groups = new FakeGroups();
  const templates = new FakeTemplates();
  const clock = new FakeClock();
  return {
    access,
    backups: new FakeBackups(),
    business: new FakeBusiness(),
    campaigns: new FakeCampaigns(templates, clock),
    customers: new FakeCustomers(suppressions, groups),
    dailyLimit: new FakeDailyLimit(),
    groups,
    senders: new FakeSenders(),
    suppressions,
    templates,
    testEmails: new FakeTestEmails(),
    pictures: new FakePictures(),
    clock,
    sha256: (text: string) => Promise.resolve(createHash('sha256').update(text).digest('hex')),
    randomBytes: (count: number) => {
      calls += 1;
      // A byte starts again after 255, so the first one keeps later calls apart.
      return new Uint8Array(count).fill(calls).fill(calls ^ (calls >> 8), 0, 1);
    },
    siteAddress: 'https://shop.example.com',
  } satisfies Services;
}
