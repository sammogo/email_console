import { useCallback, useState } from 'react';
import {
  checkDetails,
  footerText,
  saveDetails,
  type BusinessDetails,
  type BusinessServices,
  type SaveDetailsResult,
} from '../modules/campaigns/business-details.ts';
import type { DailyLimitServices } from '../modules/sending/daily-limit.ts';
import { DailyLimit } from './DailyLimit.tsx';
import { EmptyState, ErrorMessage } from './parts.tsx';
import { SendingAccount, type SendingAccountServices } from './SendingAccount.tsx';
import { useAction } from './use-action.ts';
import { useTask } from './use-task.ts';
import { Waiting } from './Waiting.tsx';

const PARTS = {
  name: 'Business name',
  address: 'Mailing address',
  contact: 'Contact email address or phone number',
};
const REASONS = {
  'invalid-email': 'Please check the email address. It should look like ana@example.com.',
  'name-too-long': 'The business name can have up to 100 characters.',
  'address-too-long': 'The mailing address can have up to 500 characters.',
  'phone-too-long': 'The phone number can have up to 50 characters.',
};

export function SettingsPage({
  services,
}: {
  services: BusinessServices & SendingAccountServices & DailyLimitServices;
}) {
  const { business } = services;
  const { outcome, retry } = useTask(useCallback(() => business.get(), [business]));
  if (outcome.status !== 'done') return <Waiting outcome={outcome} retry={retry} />;
  return (
    <>
      <EditDetails services={services} loaded={outcome.value} />
      <SendingAccount services={services} />
      <DailyLimit services={services} />
    </>
  );
}

function EditDetails({
  services,
  loaded,
}: {
  services: BusinessServices;
  loaded: BusinessDetails;
}) {
  const [saved, setSaved] = useState(loaded);
  const [typed, setTyped] = useState(loaded);
  const [result, setResult] = useState<SaveDetailsResult>();
  const { run, busy, error } = useAction(async () => {
    setResult(undefined);
    const outcome = await saveDetails(services, typed);
    setResult(outcome);
    if (outcome.status !== 'saved') return;
    setSaved(outcome.details);
    setTyped(outcome.details);
  });
  /** What every field has in common. */
  const field = (name: keyof BusinessDetails) => ({
    value: typed[name],
    // What is typed while saving would be lost afterwards.
    readOnly: busy,
    onChange: (event: { target: { value: string } }) => {
      setTyped({ ...typed, [name]: event.target.value });
      // The new text is not saved yet.
      setResult(undefined);
    },
  });

  return (
    <>
      <MissingDetails saved={saved} />
      <h2>Business details</h2>
      <p>
        These details appear at the end of every email. As contact, an email address or a phone
        number is enough.
      </p>
      <form
        // The browser's own check allows "shop@example" and has other messages.
        noValidate
        autoComplete="off"
        onSubmit={(event) => {
          event.preventDefault();
          void run();
        }}
      >
        <label className="field">
          Business name
          <input type="text" {...field('name')} />
        </label>
        <label className="field">
          Mailing address
          <textarea rows={4} {...field('address')} />
        </label>
        <label className="field">
          Contact email address
          <input type="email" {...field('email')} />
        </label>
        <label className="field">
          Contact phone number
          <input type="tel" {...field('phone')} />
        </label>
        <button type="submit" aria-disabled={busy}>
          Save
        </button>
        {error !== undefined && <ErrorMessage error={error} />}
        {result &&
          (result.status === 'saved' ? (
            <p role="status">The business details were saved.</p>
          ) : (
            <p role="alert" className="error">
              {REASONS[result.status]}
            </p>
          ))}
      </form>
      <FooterPreview typed={typed} />
    </>
  );
}

/** Looks only at the saved details, because emails use those. */
function MissingDetails({ saved }: { saved: BusinessDetails }) {
  const check = checkDetails(saved);
  if (check.status === 'complete') return null;
  return (
    <section aria-label="Missing details" className="error">
      <p>No email can be sent yet. Fill in and save what is missing:</p>
      <ul>
        {check.missing.map((part) => (
          <li key={part}>{PARTS[part]}</li>
        ))}
      </ul>
    </section>
  );
}

function FooterPreview({ typed }: { typed: BusinessDetails }) {
  const footer = footerText(typed);
  return (
    <section aria-label="Footer preview">
      <h2>Footer preview</h2>
      {footer ? (
        <p className="as-typed">{footer}</p>
      ) : (
        <EmptyState>The footer is still empty.</EmptyState>
      )}
    </section>
  );
}
