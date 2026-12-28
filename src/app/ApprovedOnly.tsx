import { useCallback, useEffect, useState, type ReactNode } from 'react';
import type { Access } from '../modules/access/access.ts';
import { SignInPage } from './SignInPage.tsx';
import { useTask } from './use-task.ts';
import { Waiting } from './Waiting.tsx';

interface Props {
  access: Access;
  /** Shows the panel. It is called only for an approved account. */
  children: (address: string) => ReactNode;
}

export function ApprovedOnly({ access, children }: Props) {
  // Undefined means that Firebase has not said yet whether somebody is signed in.
  const [address, setAddress] = useState<string | null>();
  useEffect(() => access.onAccount(setAddress), [access]);

  if (address === undefined) return <p role="status">Loading…</p>;
  if (address === null) return <SignInPage access={access} />;
  // The key makes sure that one account never sees the answer for another.
  return (
    <CheckApproval key={address} access={access} address={address}>
      {children}
    </CheckApproval>
  );
}

function CheckApproval({ access, address, children }: Props & { address: string }) {
  const check = useCallback(() => access.isApproved(address), [access, address]);
  const { outcome, retry } = useTask(check);

  if (outcome.status !== 'done') {
    return <Waiting failed={outcome.status === 'failed'} retry={retry} />;
  }
  if (outcome.value) return children(address);
  return (
    <>
      <p>This account does not have access</p>
      <button type="button" onClick={() => void access.signOut()}>
        Use another account
      </button>
    </>
  );
}
