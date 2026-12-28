import type { Customer } from '../modules/contacts/customers.ts';
import { ErrorMessage } from './parts.tsx';
import { useAction } from './use-action.ts';

interface Props {
  loadPage: () => Promise<Customer[]>;
  onMore: (customers: Customer[]) => void;
}

/** The button below a list of customers that has another page. */
export function ShowMore({ loadPage, onMore }: Props) {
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
