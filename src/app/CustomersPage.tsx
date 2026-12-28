import { useCallback, useState } from 'react';
import {
  fullName,
  type AddServices,
  type Customer,
  type CustomerStore,
} from '../modules/contacts/customers.ts';
import { AddCustomer } from './AddCustomer.tsx';
import { EmptyState, ErrorMessage } from './parts.tsx';
import { useAction } from './use-action.ts';
import { useTask } from './use-task.ts';
import { Waiting } from './Waiting.tsx';

const PAGE_SIZE = 50;

interface Loaded {
  total: number;
  customers: Customer[];
}

export function CustomersPage({ services }: { services: AddServices }) {
  const { customers: store } = services;
  const load = useCallback(async (): Promise<Loaded> => {
    // Counting comes first, because only it reliably reports that the free limit is used up.
    const total = await store.count();
    return { total, customers: await store.list(PAGE_SIZE) };
  }, [store]);
  const { outcome, retry } = useTask(load);
  if (outcome.status !== 'done') return <Waiting outcome={outcome} retry={retry} />;
  return <AddAndList services={services} loaded={outcome.value} />;
}

function AddAndList({ services, loaded }: { services: AddServices; loaded: Loaded }) {
  const [{ total, customers }, setShown] = useState(loaded);
  return (
    <>
      <AddCustomer
        services={services}
        // Showing her directly saves reading the list again.
        onAdded={(customer) =>
          setShown((shown) => ({
            total: shown.total + 1,
            customers: [customer, ...shown.customers],
          }))
        }
      />
      {customers.length === 0 ? (
        <EmptyState>
          There are no customers yet. Add the first one with the form above. Importing a list from a
          file will be possible soon.
        </EmptyState>
      ) : (
        <>
          <p>
            {total.toLocaleString('en-US')} {total === 1 ? 'customer' : 'customers'}
          </p>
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
          {customers.length < total && (
            <ShowMore
              store={services.customers}
              after={customers.at(-1)}
              onMore={(more) =>
                setShown((shown) => {
                  // With a wrong clock, a customer who was just added can come up again.
                  const known = new Set(shown.customers.map(({ id }) => id));
                  const all = [...shown.customers, ...more.filter(({ id }) => !known.has(id))];
                  // After the last page, the list is more up to date than the first count.
                  return {
                    total: more.length < PAGE_SIZE ? all.length : shown.total,
                    customers: all,
                  };
                })
              }
            />
          )}
        </>
      )}
    </>
  );
}

interface ShowMoreProps {
  store: CustomerStore;
  after: Customer | undefined;
  onMore: (customers: Customer[]) => void;
}

function ShowMore({ store, after, onMore }: ShowMoreProps) {
  const { run, busy, error } = useAction(async () => onMore(await store.list(PAGE_SIZE, after)));
  return (
    <>
      {error !== undefined && <ErrorMessage error={error} />}
      <button type="button" aria-disabled={busy} onClick={() => void run()}>
        Show more
      </button>
    </>
  );
}
