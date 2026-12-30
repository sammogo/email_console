import { useCallback, useState } from 'react';
import type { AddServices } from '../modules/contacts/customers.ts';
import { sortByName, type Group, type GroupServices } from '../modules/groups/groups.ts';
import type { SenderServices } from '../modules/sending/sending-account.ts';
import { AddCustomer } from './AddCustomer.tsx';
import { AddToGroup } from './AddToGroup.tsx';
import { customerCount, PAGE_SIZE, readAll, withNextPage, type Loaded } from './customer-pages.ts';
import { CustomerList } from './CustomerList.tsx';
import { ErasureNotice } from './ErasureNotice.tsx';
import { EmptyState } from './parts.tsx';
import { SearchCustomers } from './SearchCustomers.tsx';
import { SelectCustomers } from './SelectCustomers.tsx';
import { ShowMore } from './ShowMore.tsx';
import { useSelection } from './use-selection.ts';
import { useTask } from './use-task.ts';
import { Waiting } from './Waiting.tsx';

const IMPORT = '#/customers/import';

type PageServices = AddServices & Pick<GroupServices, 'groups'> & SenderServices;

export function CustomersPage({ services }: { services: PageServices }) {
  const { customers: store, groups } = services;
  const load = useCallback(async () => {
    // Counting comes first, because only it reliably reports that the free limit is used up.
    const total = await store.count();
    const [customers, allGroups] = await Promise.all([store.list(PAGE_SIZE), groups.list()]);
    return { loaded: { total, customers }, groups: sortByName(allGroups) };
  }, [store, groups]);
  const { outcome, retry } = useTask(load);
  if (outcome.status !== 'done') return <Waiting outcome={outcome} retry={retry} />;
  return (
    <>
      <ErasureNotice services={services} />
      <AddAndList services={services} {...outcome.value} />
    </>
  );
}

interface AddAndListProps {
  services: PageServices;
  loaded: Loaded;
  groups: Group[];
}

function AddAndList({ services, loaded, groups }: AddAndListProps) {
  const { customers: store } = services;
  const [{ total, customers }, setShown] = useState(loaded);
  const selection = useSelection();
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
        <>
          <SelectCustomers
            selection={selection}
            loadAll={() => readAll((limit, after) => store.list(limit, after))}
          >
            <AddToGroup store={store} groups={groups} selection={selection} />
          </SelectCustomers>
          {/* Adding a customer changes the key. That ends a search, so that the list shows her. */}
          <SearchCustomers
            key={customers[0]?.id}
            store={store}
            list={(found) => <CustomerList customers={found} selection={selection} />}
          >
            <p>{customerCount(total)}</p>
            <p>
              <a href={IMPORT}>Check a file with customers</a>
            </p>
            <CustomerList customers={customers} selection={selection} />
            {customers.length < total && (
              <ShowMore
                loadPage={() => store.list(PAGE_SIZE, customers.at(-1))}
                onMore={(more) => setShown((shown) => withNextPage(shown, more))}
              />
            )}
          </SearchCustomers>
        </>
      )}
    </>
  );
}
