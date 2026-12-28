import { useCallback, useEffect, useState, type ReactNode } from 'react';
import type { Access } from '../modules/access/access.ts';
import { FrontPage, Loading } from './parts.tsx';
import { SignInPage } from './SignInPage.tsx';
import { SignOutButton } from './SignOutButton.tsx';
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

  if (typeof address !== 'string') {
    return <FrontPage>{address === null ? <SignInPage access={access} /> : <Loading />}</FrontPage>;
  }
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
    return (
      <FrontPage>
        <Waiting outcome={outcome} retry={retry} />
      </FrontPage>
    );
  }
  if (outcome.value) return children(address);
  return (
    <FrontPage>
      <p>This account does not have access</p>
      <SignOutButton access={access} label="Use another account" />
    </FrontPage>
  );
}
