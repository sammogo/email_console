import { fullName, type Customer } from '../modules/contacts/customers.ts';

/** Customers with a link to their own page. */
export function CustomerList({ customers }: { customers: Customer[] }) {
  return (
    <ul className="list" aria-label="Customers">
      {customers.map((customer) => (
        <li key={customer.id}>
          <a href={`#/customers/${customer.id}`}>
            {fullName(customer) && <div>{fullName(customer)}</div>}
            <div>{customer.email}</div>
          </a>
        </li>
      ))}
    </ul>
  );
}
