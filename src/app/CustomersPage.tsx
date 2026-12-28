import { useCallback, useState } from 'react';
import type { AddServices } from '../modules/contacts/customers.ts';
import { AddCustomer } from './AddCustomer.tsx';
import { customerCount, PAGE_SIZE, withNextPage, type Loaded } from './customer-pages.ts';
import { CustomerList } from './CustomerList.tsx';
import { EmptyState } from './parts.tsx';
import { SearchCustomers } from './SearchCustomers.tsx';
import { ShowMore } from './ShowMore.tsx';
import { useTask } from './use-task.ts';
import { Waiting } from './Waiting.tsx';

const IMPORT = '#/customers/import';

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
          There are no customers yet. Add the first one with the form above, or{' '}
          <a href={IMPORT}>check a file with customers</a>.
        </EmptyState>
      ) : (
        // Adding a customer changes the key. That ends a search, so that the list shows her.
        <SearchCustomers key={customers[0]?.id} store={services.customers}>
          <p>{customerCount(total)}</p>
          <p>
            <a href={IMPORT}>Check a file with customers</a>
          </p>
          <CustomerList customers={customers} />
          {customers.length < total && (
            <ShowMore
              loadPage={() => services.customers.list(PAGE_SIZE, customers.at(-1))}
              onMore={(more) => setShown((shown) => withNextPage(shown, more))}
            />
          )}
        </SearchCustomers>
      )}
    </>
  );
}
