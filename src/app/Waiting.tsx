import { ErrorMessage, Loading } from './parts.tsx';
import type { Unfinished } from './use-task.ts';

/** Shows that a task is loading, or explains its failure and offers to try again. */
export function Waiting({ outcome, retry }: { outcome: Unfinished; retry: () => void }) {
  if (outcome.status === 'loading') return <Loading />;
  return (
    <>
      <ErrorMessage error={outcome.error} />
      <button type="button" onClick={retry}>
        Try again
      </button>
    </>
  );
}
