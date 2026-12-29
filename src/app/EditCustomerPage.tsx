import { useCallback, useState } from 'react';
import {
  editCustomer,
  type AddServices,
  type Customer,
  type EditResult,
} from '../modules/contacts/customers.ts';
import { ChangedElsewhere } from './ChangedElsewhere.tsx';
import { ConfirmDialog } from './ConfirmDialog.tsx';
import { CustomerForm, NotSaved } from './CustomerForm.tsx';
import { useAction } from './use-action.ts';
import { useIsOpen } from './use-is-open.ts';
import { useTask } from './use-task.ts';
import { Waiting } from './Waiting.tsx';

type EditServices = Pick<AddServices, 'customers' | 'sha256'>;

const LIST = '#/customers';

export function EditCustomerPage({ services, id }: { services: EditServices; id: string }) {
  const { customers } = services;
  const { outcome, retry } = useTask(useCallback(() => customers.get(id), [customers, id]));
  if (outcome.status !== 'done') return <Waiting outcome={outcome} retry={retry} />;
  return outcome.value ? (
    <EditCustomer services={services} customer={outcome.value} />
  ) : (
    <>
      <p>This customer does not exist.</p>
      <p>
        <a href={LIST}>Back to Customers</a>
      </p>
    </>
  );
}

function EditCustomer({ services, customer }: { services: EditServices; customer: Customer }) {
  const { id, email, firstName, lastName } = customer;
  const [typed, setTyped] = useState({ email, firstName, lastName });
  const [result, setResult] = useState<EditResult>();
  const [deleting, setDeleting] = useState(false);
  /** Where she is now, when another device changed her address before she could be deleted. */
  const [moved, setMoved] = useState<Customer>();
  const isOpen = useIsOpen();
  /** Leaves this page for good, so that the Back button does not return to an old form. */
  const goTo = (address: string) => {
    if (isOpen.current) window.location.replace(address);
  };
  const forgetResults = () => {
    setResult(undefined);
    setMoved(undefined);
  };
  const action = useAction(async () => {
    forgetResults();
    const edited = await editCustomer(services, customer, typed);
    setResult(edited);
    if (edited.status === 'saved') goTo(`${LIST}/${edited.id}`);
  });

  return (
    <>
      <CustomerForm typed={typed} onType={setTyped} action={action} submitLabel="Save">
        {result && result.status !== 'saved' && <NotSaved result={result} />}
      </CustomerForm>
      <p>
        <a href={`${LIST}/${id}`}>Back without saving</a>
      </p>
      <button
        type="button"
        onClick={() => {
          forgetResults();
          action.forgetError();
          setDeleting(true);
        }}
      >
        Delete customer
      </button>
      {moved && <ChangedElsewhere current={moved} />}
      {deleting && (
        <ConfirmDialog
          title="Delete customer?"
          confirmLabel="Delete"
          action={async () => {
            const { customers } = services;
            const removed = await customers.remove(customer);
            const current = removed ? undefined : await customers.withLinkCode(customer.linkCode);
            // Without a current record she is gone, also when another device deleted her.
            if (current) setMoved(current);
            else goTo(LIST);
          }}
          onClose={() => setDeleting(false)}
        >
          {firstName || lastName || email} will be deleted. This cannot be undone. If she
          unsubscribed, her address stays blocked.
        </ConfirmDialog>
      )}
    </>
  );
}
