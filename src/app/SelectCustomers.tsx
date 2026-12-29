import type { ReactNode } from 'react';
import type { Customer } from '../modules/contacts/customers.ts';
import type { CustomerKey } from '../modules/suppression/do-not-send.ts';
import { customerCount } from './customer-pages.ts';
import { ErrorMessage } from './parts.tsx';
import { useAction } from './use-action.ts';
import type { Selection } from './use-selection.ts';

interface Props {
  selection: Selection<CustomerKey>;
  /** Reads all customers, also those that are not shown. */
  loadAll: () => Promise<Customer[]>;
  /** What can be done with the selected customers. */
  children?: ReactNode;
}

/** Says how many customers are selected. CustomerList has the checkboxes. */
export function SelectCustomers({ selection, loadAll, children }: Props) {
  const { run, busy, error } = useAction(async () => selection.replace(await loadAll()));
  const count = selection.customers.size;
  return (
    <section aria-label="Selected customers">
      <p aria-live="polite">
        {count === 0 ? 'No customers selected' : `${customerCount(count)} selected`}
      </p>
      <div className="buttons">
        <button type="button" aria-disabled={busy} onClick={() => void run()}>
          Select all customers
        </button>
        {/* Not `disabled`, because the pressed button would then lose the keyboard focus. */}
        <button type="button" aria-disabled={count === 0} onClick={() => selection.replace([])}>
          Clear selection
        </button>
      </div>
      {error !== undefined && <ErrorMessage error={error} />}
      {children}
    </section>
  );
}
