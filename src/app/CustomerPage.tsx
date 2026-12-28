import { useCallback } from 'react';
import { fullName, type CustomerStore } from '../modules/contacts/customers.ts';
import type { SuppressionServices } from '../modules/suppression/do-not-send.ts';
import { DoNotSend } from './DoNotSend.tsx';
import { useTask } from './use-task.ts';
import { Waiting } from './Waiting.tsx';

interface Props {
  services: SuppressionServices & { customers: CustomerStore };
  id: string;
}

export function CustomerPage({ services, id }: Props) {
  const { customers, suppressions } = services;
  const load = useCallback(
    () => Promise.all([customers.get(id), suppressions.get(id)]),
    [customers, suppressions, id],
  );
  const { outcome, retry } = useTask(load);
  if (outcome.status !== 'done') return <Waiting outcome={outcome} retry={retry} />;
  const [customer, entry] = outcome.value;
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
