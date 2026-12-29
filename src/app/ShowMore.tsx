import { ErrorMessage } from './parts.tsx';
import { useAction } from './use-action.ts';

interface Props<T> {
  loadPage: () => Promise<T[]>;
  onMore: (customers: T[]) => void;
}

/** The button below a list of customers that has another page. */
export function ShowMore<T>({ loadPage, onMore }: Props<T>) {
  const { run, busy, error } = useAction(async () => onMore(await loadPage()));
  return (
    <>
      {error !== undefined && <ErrorMessage error={error} />}
      <button type="button" aria-disabled={busy} onClick={() => void run()}>
        Show more
      </button>
    </>
  );
}
