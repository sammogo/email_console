import { useCallback, useState } from 'react';
import type { Customer, CustomerStore } from '../modules/contacts/customers.ts';
import type { CustomerKey } from '../modules/suppression/do-not-send.ts';
import { customerCount, PAGE_SIZE, withNextPage, type Loaded } from './customer-pages.ts';
import { CustomerList } from './CustomerList.tsx';
import { SearchCustomers } from './SearchCustomers.tsx';
import { SelectCustomers } from './SelectCustomers.tsx';
import { ShowMore } from './ShowMore.tsx';
import type { Selection } from './use-selection.ts';
import { useTask } from './use-task.ts';
import { Waiting } from './Waiting.tsx';

interface Props {
  store: CustomerStore;
  /** How many customers there are. */
  total: number;
  selection: Selection<CustomerKey>;
}

/** Selects customers by hand. It reads only the first page until she asks for more. */
export function ChooseCustomers({ store, total, selection }: Props) {
  const { outcome, retry } = useTask(useCallback(() => store.list(PAGE_SIZE), [store]));
  if (outcome.status !== 'done') return <Waiting outcome={outcome} retry={retry} />;
  return (
    <SearchAndList
      store={store}
      selection={selection}
      loaded={{ total, customers: outcome.value }}
    />
  );
}

interface SearchAndListProps extends Omit<Props, 'total'> {
  loaded: Loaded;
}

function SearchAndList({ store, selection, loaded }: SearchAndListProps) {
  const [{ total, customers }, setShown] = useState(loaded);
  const showMore = (more: Customer[]) => setShown((shown) => withNextPage(shown, more));
  return (
    <>
      <SelectCustomers selection={selection} loadAll={() => store.listAll()} />
      <SearchCustomers
        store={store}
        list={(found) => <CustomerList customers={found} selection={selection} />}
      >
        <p>{customerCount(total)}</p>
        <CustomerList customers={customers} selection={selection} />
        {customers.length < total && (
          <ShowMore loadPage={() => store.list(PAGE_SIZE, customers.at(-1))} onMore={showMore} />
        )}
      </SearchCustomers>
    </>
  );
}
