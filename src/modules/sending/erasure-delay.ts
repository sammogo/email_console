/** Tells the owner when the names of deleted customers stay in the campaigns for now. */
import type { CustomerStore } from '../contacts/customers.ts';
import { loadSendingAccounts, type SenderServices } from './sending-account.ts';

export interface ErasureServices extends SenderServices {
  customers: Pick<CustomerStore, 'hasOpenErasures'>;
}

/** Why nobody can erase them. Nothing when that is not the case, or when there is nobody to erase. */
export type ErasureDelay = 'not-connected' | 'not-responding' | undefined;

/** Every connected account can erase, so one that responds is enough, also if it is not chosen. */
export async function checkErasureDelay({
  customers,
  ...services
}: ErasureServices): Promise<ErasureDelay> {
  // Nearly always, this one read is all that it costs.
  if (!(await customers.hasOpenErasures())) return undefined;
  const { accounts } = await loadSendingAccounts(services);
  if (accounts.length === 0) return 'not-connected';
  return accounts.some(({ responding }) => responding) ? undefined : 'not-responding';
}
