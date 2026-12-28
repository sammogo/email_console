import type { ReactNode } from 'react';
import type { AddResult, EditResult, TypedCustomer } from '../modules/contacts/customers.ts';
import { ErrorMessage } from './parts.tsx';
import type { Action } from './use-action.ts';

interface Props {
  typed: TypedCustomer;
  onType: (typed: TypedCustomer) => void;
  /** Runs when the form is sent. */
  action: Action;
  submitLabel: string;
  /** The result, below the button. */
  children: ReactNode;
}

const FIELDS = [
  { name: 'firstName', label: 'First name (optional)', type: 'text' },
  { name: 'lastName', label: 'Last name (optional)', type: 'text' },
  { name: 'email', label: 'Email address', type: 'email' },
] as const;

/** The fields for adding and for editing a customer. */
export function CustomerForm({ typed, onType, action, submitLabel, children }: Props) {
  const { run, busy, error } = action;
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
      {FIELDS.map(({ name, label, type }) => (
        <label key={name} className="field">
          {label}
          <input
            type={type}
            value={typed[name]}
            // What is typed while saving would be lost afterwards.
            readOnly={busy}
            onChange={(event) => onType({ ...typed, [name]: event.target.value })}
          />
        </label>
      ))}
      <button type="submit" aria-disabled={busy}>
        {submitLabel}
      </button>
      {error !== undefined && <ErrorMessage error={error} />}
      {children}
    </form>
  );
}

type Refusal = Exclude<AddResult | EditResult, { status: 'added' | 'saved' }>;

const REASONS = {
  'invalid-address': 'Please check the email address. It should look like ana@example.com.',
  'name-too-long': 'A name can have up to 100 characters.',
  missing:
    'Nothing was saved. This customer was deleted, or her email address was changed on another device.',
  'damaged-entry':
    'Nothing was saved. The email address cannot be changed, because a do-not-send entry is damaged.',
};

/** Explains why a customer was not saved. */
export function NotSaved({ result }: { result: Refusal }) {
  return (
    <p role="alert" className="error">
      {result.status === 'exists' ? (
        <>
          A customer with this email address already exists.{' '}
          <a href={`#/customers/${result.id}`}>Show this customer</a>
        </>
      ) : (
        REASONS[result.status]
      )}
    </p>
  );
}
