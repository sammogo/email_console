import { useRef, useState, type ReactNode } from 'react';
import { findCustomers, type CustomerStore, type Found } from '../modules/contacts/customers.ts';
import type { CustomerKey } from '../modules/suppression/do-not-send.ts';
import { CustomerList } from './CustomerList.tsx';
import { ErrorMessage } from './parts.tsx';
import { useAction } from './use-action.ts';
import type { Selection } from './use-selection.ts';

interface Props {
  store: CustomerStore;
  selection: Selection<CustomerKey>;
  /** The normal list, shown while there is no search. */
  children: ReactNode;
}

/** Searches when the form is sent and not at every letter, because each search reads customers. */
export function SearchCustomers({ store, selection, children }: Props) {
  const [typed, setTyped] = useState('');
  const [found, setFound] = useState<Found>();
  const input = useRef<HTMLInputElement>(null);
  const { run, busy, error, forgetError } = useAction(async () =>
    setFound(await findCustomers(store, typed)),
  );
  const clear = () => {
    setTyped('');
    setFound(undefined);
    forgetError();
    // The pressed button disappears.
    input.current?.focus();
  };

  return (
    <>
      <form
        role="search"
        autoComplete="off"
        onSubmit={(event) => {
          event.preventDefault();
          void run();
        }}
      >
        <label className="field">
          Search by first name, last name or email
          <input
            ref={input}
            type="search"
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
          />
        </label>
        <div className="buttons">
          <button type="submit" aria-disabled={busy}>
            Search
          </button>
          {found && (
            <button type="button" disabled={busy} onClick={clear}>
              Clear search
            </button>
          )}
        </div>
        {error !== undefined && <ErrorMessage error={error} />}
      </form>
      {found ? (
        <>
          <p role="status">{summary(found)}</p>
          {found.customers.length > 0 && (
            <CustomerList customers={found.customers} selection={selection} />
          )}
        </>
      ) : (
        children
      )}
    </>
  );
}

function summary({ customers: { length }, complete }: Found): string {
  if (!complete) {
    return `The first ${length} matches are shown. Type more letters to find the others.`;
  }
  if (length === 0) return 'No customers found';
  return length === 1 ? '1 customer found' : `${length} customers found`;
}
