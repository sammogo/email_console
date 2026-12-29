import type { Access } from '../modules/access/access.ts';
import { leaveBy } from './leaving.ts';
import { ErrorMessage } from './parts.tsx';
import { useAction } from './use-action.ts';

export function SignOutButton({ access, label }: { access: Access; label: string }) {
  const { run, busy, error } = useAction(() => leaveBy(() => access.signOut()));
  return (
    <>
      <button type="button" aria-disabled={busy} onClick={() => void run()}>
        {label}
      </button>
      {error !== undefined && <ErrorMessage error={error} />}
    </>
  );
}
