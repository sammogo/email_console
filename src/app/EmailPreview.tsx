import { useCallback, useRef, useState } from 'react';
import type { BusinessDetails, BusinessServices } from '../modules/campaigns/business-details.ts';
import { fullName, type Customer, type CustomerStore } from '../modules/contacts/customers.ts';
import type { EmailProblem } from '../modules/sending/build-email.ts';
import { EXAMPLE_CUSTOMER, previewEmail } from '../modules/sending/preview-email.ts';
import {
  loadSendingAccounts,
  type SenderServices,
  type SendingCheck,
} from '../modules/sending/sending-account.ts';
import type { TestEmailServices } from '../modules/sending/test-email.ts';
import type { TemplatePicture } from '../modules/templates/pictures.ts';
import type { TemplateContent } from '../modules/templates/templates.ts';
import { MissingParts } from './MissingParts.tsx';
import { SearchCustomers } from './SearchCustomers.tsx';
import { SendTest } from './SendTest.tsx';
import { PHONE_WIDTH, senderLine, ShownEmail, WidthChoice } from './ShownEmail.tsx';
import { explain } from './TemplateProblems.tsx';
import { useTask } from './use-task.ts';
import { Waiting } from './Waiting.tsx';

export type PreviewServices = BusinessServices &
  SenderServices &
  TestEmailServices & { customers: CustomerStore };

const SETTINGS = '#/settings';

interface Props {
  services: PreviewServices;
  /** The address of the signed-in owner. Only she can get a test. */
  account: string;
  /** Can be unsaved and incomplete. */
  template: Omit<TemplateContent, 'name'>;
  /** Can be unsaved too. */
  pictures: TemplatePicture[];
}

/** Shows the finished email for a customer that the owner chooses. It works on any screen. */
export function EmailPreview({ services, account, template, pictures }: Props) {
  const { business, customers, senders, clock } = services;
  const load = useCallback(async () => {
    const [details, { check }] = await Promise.all([
      business.get(),
      loadSendingAccounts({ senders, clock }),
    ]);
    return { details, check };
  }, [business, senders, clock]);
  const { outcome, retry } = useTask(load);
  /** Each choice has a new number, also when the same customer is chosen again. */
  const [choice, setChoice] = useState<{ number: number; id?: string }>({ number: 0 });
  const [width, setWidth] = useState(PHONE_WIDTH);
  const email = useRef<HTMLElement>(null);

  if (outcome.status !== 'done') return <Waiting outcome={outcome} retry={retry} />;
  return (
    <>
      <p>This only shows the email. Choosing a customer sends nothing to her.</p>
      <SearchCustomers
        // A choice ends the search, so that the email is not far below a long list.
        key={choice.number}
        store={customers}
        list={(found) => (
          <ul className="list" aria-label="Customers found">
            {found.map((customer) => (
              <li key={customer.id}>
                <button
                  type="button"
                  onClick={() => {
                    setChoice({ number: choice.number + 1, id: customer.id });
                    // The pressed button disappears.
                    email.current?.focus();
                  }}
                >
                  {nameAndAddress(customer)}
                </button>
              </li>
            ))}
          </ul>
        )}
      />
      <WidthChoice width={width} onChange={setWidth} />
      <section ref={email} aria-label="Finished email" tabIndex={-1}>
        <EmailForCustomer
          // Starts again for each choice, so a late answer for an earlier one is ignored.
          key={choice.number}
          services={services}
          account={account}
          id={choice.id}
          template={template}
          pictures={pictures}
          details={outcome.value.details}
          check={outcome.value.check}
          width={width}
        />
      </section>
    </>
  );
}

export const nameAndAddress = (customer: Pick<Customer, 'email' | 'firstName' | 'lastName'>) =>
  `${fullName(customer)} ${customer.email}`.trim();

interface EmailForCustomerProps extends Props {
  /** Without it, the newest customer is shown, which reads only one. */
  id: string | undefined;
  details: BusinessDetails;
  check: SendingCheck;
  width: number;
}

function EmailForCustomer({
  services,
  account,
  id,
  template,
  pictures,
  details,
  check,
  width,
}: EmailForCustomerProps) {
  const { customers: store, siteAddress } = services;
  const load = useCallback(
    async () =>
      id === undefined ? ((await store.list(1))[0] ?? EXAMPLE_CUSTOMER) : await store.get(id),
    [store, id],
  );
  const { outcome, retry } = useTask(load);
  if (outcome.status !== 'done') return <Waiting outcome={outcome} retry={retry} />;
  const customer = outcome.value;
  if (!customer) {
    return (
      <p role="alert" className="error">
        This customer was deleted or has another address now. Please search again.
      </p>
    );
  }
  const { email, problems } = previewEmail({ template, pictures, customer, details, siteAddress });
  return (
    <>
      <p>
        {customer === EXAMPLE_CUSTOMER
          ? 'There are no customers yet, so this is the made-up customer Ana Example.'
          : `Shown for ${nameAndAddress(customer)}`}
      </p>
      {problems.length > 0 && (
        <section aria-label="Problems in this email" className="error">
          <p>This email cannot be sent yet:</p>
          <ul>
            {problems.map((problem) => (
              <li key={JSON.stringify(problem)}>
                <Explanation problem={problem} />
              </li>
            ))}
          </ul>
        </section>
      )}
      <SendTest
        services={services}
        account={account}
        template={template}
        pictures={pictures}
        customer={customer}
        explainEmail={(problem) => <Explanation problem={problem} />}
      />
      <ShownEmail
        email={email}
        from={<From name={email.senderName} check={check} />}
        width={width}
      />
    </>
  );
}

function From({ name, check }: { name: string; check: SendingCheck }) {
  const line = senderLine(name, check);
  if (check.status === 'ready') return line;
  return (
    <>
      <p>{line}</p>
      <p>{check.reason}</p>
      <p>{check.nextStep}</p>
      <a href={SETTINGS}>Sending account in Settings</a>
    </>
  );
}

/** Says in plain words what prevents an email. */
export function Explanation({ problem }: { problem: EmailProblem }) {
  switch (problem.kind) {
    case 'incomplete-details':
      return (
        <>
          These business details are missing:
          <MissingParts missing={problem.missing} />
          <a href={SETTINGS}>Business details in Settings</a>
        </>
      );
    case 'empty':
      return `The ${problem.place} is empty.`;
    case 'invalid-button-address':
      return 'The button is not shown, because its address is missing or not correct. It should look like https://example.com/sale.';
    case 'missing-picture':
      return `Picture ${problem.picture} is not shown, because it is missing or empty. Remove it and add it again.`;
    case 'no-description':
    case 'long-description':
    case 'field-in-description':
      return explain(problem);
    case 'invalid-recipient':
      return 'The email address of this customer is not correct.';
    case 'invalid-link-code':
      return 'The unsubscribe link of this customer is damaged.';
    case 'invalid-site-address':
      return 'The unsubscribe link cannot work at the web address where the Email Console is open now.';
  }
}
