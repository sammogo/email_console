import { useCallback } from 'react';
import { fullName, type CustomerStore } from '../modules/contacts/customers.ts';
import { useTask } from './use-task.ts';
import { Waiting } from './Waiting.tsx';

export function CustomerPage({ customers, id }: { customers: CustomerStore; id: string }) {
  const load = useCallback(() => customers.get(id), [customers, id]);
  const { outcome, retry } = useTask(load);
  if (outcome.status !== 'done') return <Waiting outcome={outcome} retry={retry} />;
  const customer = outcome.value;
  return (
    <>
      {customer ? (
        <dl>
          <dt>Name</dt>
          <dd>{fullName(customer) || 'No name'}</dd>
          <dt>Email address</dt>
          <dd>{customer.email}</dd>
        </dl>
      ) : (
        <p>This customer does not exist.</p>
      )}
      <a href="#/customers">Back to Customers</a>
    </>
  );
}
