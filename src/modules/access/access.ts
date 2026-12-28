/** What the admin panel needs to let only approved accounts in. */
export interface Access {
  /**
   * Reports the signed-in address in lower-case letters, or null when nobody is signed in.
   * It reports once at the start and after every change, until the returned function is called.
   */
  onAccount(listener: (address: string | null) => void): () => void;
  /** Throws when the answer is not known, such as without a connection. */
  isApproved(address: string): Promise<boolean>;
  /** Only the local test sign-in uses the address. Closing the Google window is not an error. */
  signIn(address?: string): Promise<void>;
  signOut(): Promise<void>;
}
