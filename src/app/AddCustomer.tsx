import { useState } from 'react';
import {
  addCustomer,
  fullName,
  type AddResult,
  type AddServices,
  type Customer,
} from '../modules/contacts/customers.ts';
import { CustomerForm, NotSaved } from './CustomerForm.tsx';
import { useAction } from './use-action.ts';

interface Props {
  services: AddServices;
  onAdded: (customer: Customer) => void;
}

const EMPTY = { firstName: '', lastName: '', email: '' };

export function AddCustomer({ services, onAdded }: Props) {
  const [typed, setTyped] = useState(EMPTY);
  const [result, setResult] = useState<AddResult>();
  const action = useAction(async () => {
    setResult(undefined);
    const added = await addCustomer(services, typed);
    setResult(added);
    if (added.status !== 'added') return;
    setTyped(EMPTY);
    onAdded(added.customer);
  });

  return (
    <>
      <h2>Add a customer</h2>
      <CustomerForm typed={typed} onType={setTyped} action={action} submitLabel="Add customer">
        {result &&
          (result.status === 'added' ? (
            <p role="status">{fullName(result.customer) || result.customer.email} was added.</p>
          ) : (
            <NotSaved result={result} />
          ))}
      </CustomerForm>
    </>
  );
}
