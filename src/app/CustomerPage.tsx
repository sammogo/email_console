import { useCallback } from 'react';
import { fullName, type CustomerStore } from '../modules/contacts/customers.ts';
import { sortByName, type GroupStore } from '../modules/groups/groups.ts';
import type { SuppressionServices } from '../modules/suppression/do-not-send.ts';
import { DoNotSend } from './DoNotSend.tsx';
import { GroupChoices } from './GroupChoices.tsx';
import { useTask } from './use-task.ts';
import { Waiting } from './Waiting.tsx';

interface Props {
  services: SuppressionServices & { customers: CustomerStore; groups: GroupStore };
  id: string;
}

export function CustomerPage({ services, id }: Props) {
  const { customers, suppressions, groups } = services;
  const load = useCallback(
    () => Promise.all([customers.get(id), suppressions.get(id), groups.list()]),
    [customers, suppressions, groups, id],
  );
  const { outcome, retry } = useTask(load);
  if (outcome.status !== 'done') return <Waiting outcome={outcome} retry={retry} />;
  const [customer, entry, allGroups] = outcome.value;
  return (
    <>
      {customer ? (
        <>
          <dl>
            <dt>Name</dt>
            <dd>{fullName(customer) || 'No name'}</dd>
            <dt>Email address</dt>
            <dd>{customer.email}</dd>
          </dl>
          <p>
            <a href={`#/customers/${id}/edit`}>Edit or delete</a>
          </p>
          <DoNotSend services={services} customer={customer} loaded={entry} />
          <GroupChoices store={customers} customer={customer} groups={sortByName(allGroups)} />
        </>
      ) : (
        <p>This customer does not exist.</p>
      )}
      <p>
        <a href="#/customers">Back to Customers</a>
      </p>
    </>
  );
}
