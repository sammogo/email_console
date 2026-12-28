import { fullName, type Customer } from '../modules/contacts/customers.ts';
import type { Selection } from './use-selection.ts';

interface Props {
  customers: Customer[];
  selection: Selection;
}

/** Customers with a checkbox and a link to their own page. */
export function CustomerList({ customers, selection }: Props) {
  return (
    <>
      <button type="button" onClick={() => selection.change(customers, true)}>
        Select all shown
      </button>
      <ul className="list" aria-label="Customers">
        {customers.map((customer) => (
          <li key={customer.id} className="selectable">
            {/* The label only makes the area around the small checkbox easy to press. */}
            <label className="choice">
              <input
                type="checkbox"
                aria-label={`Select ${`${fullName(customer)} ${customer.email}`.trim()}`}
                checked={selection.customers.has(customer.id)}
                onChange={(event) => selection.change([customer], event.target.checked)}
              />
            </label>
            <a href={`#/customers/${customer.id}`}>
              {fullName(customer) && <div>{fullName(customer)}</div>}
              <div>{customer.email}</div>
            </a>
          </li>
        ))}
      </ul>
    </>
  );
}
