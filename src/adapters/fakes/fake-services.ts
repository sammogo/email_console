import { createHash } from 'node:crypto';
import type { Services } from '../connect.ts';
import { FakeAccess } from './fake-access.ts';
import { FakeClock } from './fake-clock.ts';
import { FakeCustomers } from './fake-customers.ts';
import { FakeSuppressions } from './fake-suppressions.ts';

/** Everything a screen needs, without outside services. The "random" bytes are 1, then 2, and so on. */
export function fakeServices(access = new FakeAccess(['owner@example.com'])) {
  let calls = 0;
  const suppressions = new FakeSuppressions();
  return {
    access,
    customers: new FakeCustomers(suppressions),
    suppressions,
    clock: new FakeClock(),
    sha256: (text: string) => Promise.resolve(createHash('sha256').update(text).digest('hex')),
    randomBytes: (count: number) => new Uint8Array(count).fill(++calls),
  } satisfies Services;
}
