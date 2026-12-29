/** The requests that customers save with the link in an email. The cloud job applies them later. */
export interface LinkRequests {
  /** Whether a request was saved for this code. Throws when that could not be read. */
  exists(code: string): Promise<boolean>;
  /**
   * Saves a request. False means that the database refused it, because the code belongs to nobody
   * or already has a request. Throws when it is not certain whether the request was saved.
   */
  save(code: string): Promise<boolean>;
}

export type LinkResult = 'unsubscribed' | 'wrong-link' | 'failed';

/**
 * Saves the request of a customer. "unsubscribed" means that it is certainly saved, and "wrong-link"
 * that the code certainly belongs to nobody. After "failed" she can try again.
 */
export async function unsubscribeByLink(requests: LinkRequests, code: string): Promise<LinkResult> {
  let refused = false;
  try {
    if (await requests.save(code)) return 'unsubscribed';
    refused = true;
  } catch {
    // The request can still be saved, when only the answer was lost.
  }
  try {
    if (await requests.exists(code)) return 'unsubscribed';
  } catch {
    return 'failed';
  }
  return refused ? 'wrong-link' : 'failed';
}
