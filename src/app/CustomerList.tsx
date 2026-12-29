import { fullName, type Customer } from '../modules/contacts/customers.ts';
import type { CustomerKey } from '../modules/suppression/do-not-send.ts';
import { selectionKey, type Selection } from './use-selection.ts';

interface Props {
  customers: Customer[];
  selection: Selection<CustomerKey>;
}

/** Customers with a checkbox and a link to their own page. */
export function CustomerList({ customers, selection }: Props) {
  /** Also takes out her entries with an earlier address, because no list shows those. */
  const untick = ({ linkCode }: Customer) =>
    selection.remove([...selection.customers.values()].filter((one) => one.linkCode === linkCode));
  return (
    <>
      <button type="button" onClick={() => selection.add(customers)}>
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
                checked={selection.customers.has(selectionKey(customer))}
                onChange={(event) =>
                  event.target.checked ? selection.add([customer]) : untick(customer)
                }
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
