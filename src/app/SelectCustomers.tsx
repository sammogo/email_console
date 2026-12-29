import type { ReactNode } from 'react';
import type { Customer } from '../modules/contacts/customers.ts';
import type { CustomerKey } from '../modules/suppression/do-not-send.ts';
import { customerCount } from './customer-pages.ts';
import { ErrorMessage } from './parts.tsx';
import type { Selection } from './use-selection.ts';

interface Props {
  selection: Selection<CustomerKey>;
  /** Reads all customers, also those that are not shown. */
  loadAll: () => Promise<Customer[]>;
  /** Receives all customers once they are selected. */
  onLoaded?: (all: Customer[]) => void;
  /** What can be done with the selected customers. */
  children?: ReactNode;
}

/** Says how many customers are selected. CustomerList has the checkboxes. */
export function SelectCustomers({ selection, loadAll, onLoaded, children }: Props) {
  const { isReading, error } = selection;
  const count = selection.customers.size;
  return (
    <section aria-label="Selected customers">
      <p aria-live="polite">
        {count === 0 ? 'No customers selected' : `${customerCount(count)} selected`}
        {isReading && '. Selecting all customers… Please wait, or press “Clear selection” to stop.'}
      </p>
      <div className="buttons">
        <button
          type="button"
          aria-disabled={isReading}
          onClick={() => void selection.selectAll(loadAll, onLoaded)}
        >
          Select all customers
        </button>
        {/* Not `disabled`, because the pressed button would then lose the keyboard focus. */}
        <button
          type="button"
          aria-disabled={count === 0 && !isReading}
          onClick={() => selection.clear()}
        >
          Clear selection
        </button>
      </div>
      {error !== undefined && <ErrorMessage error={error} />}
      {children}
    </section>
  );
}
