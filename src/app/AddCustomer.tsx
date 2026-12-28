import { useState } from 'react';
import {
  addCustomer,
  fullName,
  type AddResult,
  type AddServices,
  type Customer,
} from '../modules/contacts/customers.ts';
import { ErrorMessage } from './parts.tsx';
import { useAction } from './use-action.ts';

interface Props {
  services: AddServices;
  onAdded: (customer: Customer) => void;
}

const EMPTY = { firstName: '', lastName: '', email: '' };
const FIELDS = [
  { name: 'firstName', label: 'First name (optional)', type: 'text' },
  { name: 'lastName', label: 'Last name (optional)', type: 'text' },
  { name: 'email', label: 'Email address', type: 'email' },
] as const;

export function AddCustomer({ services, onAdded }: Props) {
  const [typed, setTyped] = useState(EMPTY);
  const [result, setResult] = useState<AddResult>();
  const { run, busy, error } = useAction(async () => {
    setResult(undefined);
    const added = await addCustomer(services, typed);
    setResult(added);
    if (added.status !== 'added') return;
    setTyped(EMPTY);
    onAdded(added.customer);
  });

  return (
    <form
      // The browser's own check allows "ana@example" and has other messages.
      noValidate
      autoComplete="off"
      onSubmit={(event) => {
        event.preventDefault();
        void run();
      }}
    >
      <h2>Add a customer</h2>
      {FIELDS.map(({ name, label, type }) => (
        <label key={name} className="field">
          {label}
          <input
            type={type}
            value={typed[name]}
            // What is typed while saving would be lost afterwards.
            readOnly={busy}
            onChange={(event) => setTyped({ ...typed, [name]: event.target.value })}
          />
        </label>
      ))}
      <button type="submit" aria-disabled={busy}>
        Add customer
      </button>
      {error !== undefined && <ErrorMessage error={error} />}
      {result && <Result result={result} />}
    </form>
  );
}

function Result({ result }: { result: AddResult }) {
  switch (result.status) {
    case 'added':
      return <p role="status">{fullName(result.customer) || result.customer.email} was added.</p>;
    case 'exists':
      return (
        <p role="alert" className="error">
          A customer with this email address already exists.{' '}
          <a href={`#/customers/${result.id}`}>Show this customer</a>
        </p>
      );
    case 'invalid-address':
      return (
        <p role="alert" className="error">
          Please check the email address. It should look like ana@example.com.
        </p>
      );
    case 'name-too-long':
      return (
        <p role="alert" className="error">
          A name can have up to 100 characters.
        </p>
      );
  }
}
