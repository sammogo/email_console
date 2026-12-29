import { getDocsFromServer, type Firestore } from 'firebase/firestore';
import { expect, it, vi } from 'vitest';
import { FirebaseCampaigns } from './firebase-campaigns.ts';

// Queries become plain text here. tests/rules/senders.test.ts uses a real database.
vi.mock('firebase/firestore', () => ({
  collection: (_database: unknown, name: string) => name,
  where: (...condition: string[]) => condition.join(' '),
  query: (...parts: string[]) => parts.join(' where '),
  getDocsFromServer: vi.fn(),
}));

it('EC-042 AC-6: reads the counts of running campaigns only', async () => {
  const counts = { total: 10, sent: 1, failed: 1, uncertain: 1, skipped: 1 };
  vi.mocked(getDocsFromServer).mockResolvedValue({
    docs: [{ data: () => ({ status: 'running', counts }) }],
  } as never);
  const store = new FirebaseCampaigns('database' as unknown as Firestore);
  expect(await store.runningCounts()).toEqual([counts]);
  expect(getDocsFromServer).toHaveBeenCalledExactlyOnceWith('campaigns where status == running');
});
