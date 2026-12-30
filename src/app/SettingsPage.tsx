import { useCallback, useState } from 'react';
import {
  checkDetails,
  footerText,
  saveDetails,
  type BusinessDetails,
  type BusinessServices,
  type SaveDetailsResult,
} from '../modules/campaigns/business-details.ts';
import type { RestoreServices } from '../modules/backup/plan-restore.ts';
import type { DailyLimitServices } from '../modules/sending/daily-limit.ts';
import { Backup, type BackupPartServices } from './Backup.tsx';
import { DailyLimit } from './DailyLimit.tsx';
import { MissingParts } from './MissingParts.tsx';
import { EmptyState, ErrorMessage } from './parts.tsx';
import { Restore } from './Restore.tsx';
import { SendingAccount, type SendingAccountServices } from './SendingAccount.tsx';
import { useAction } from './use-action.ts';
import { useTask } from './use-task.ts';
import { Waiting } from './Waiting.tsx';

const REASONS = {
  'invalid-email': 'Please check the email address. It should look like ana@example.com.',
  'name-too-long': 'The business name can have up to 100 characters.',
  'address-too-long': 'The mailing address can have up to 500 characters.',
  'phone-too-long': 'The phone number can have up to 50 characters.',
};

export function SettingsPage({
  services,
}: {
  services: BusinessServices &
    SendingAccountServices &
    DailyLimitServices &
    BackupPartServices &
    RestoreServices;
}) {
  const { business } = services;
  const { outcome, retry } = useTask(useCallback(() => business.get(), [business]));
  /** How many restores ended, and how many of them replaced the details with `details`. */
  const [restores, setRestores] = useState(0);
  const [replaced, setReplaced] = useState<{ details?: BusinessDetails; times: number }>({
    times: 0,
  });
  if (outcome.status !== 'done') return <Waiting outcome={outcome} retry={retry} />;
  return (
    <>
      {/* A new key shows the restored settings. What she typed stays when nothing was replaced. */}
      <EditDetails
        key={`details ${replaced.times}`}
        services={services}
        loaded={replaced.details ?? outcome.value}
      />
      <SendingAccount services={services} />
      <DailyLimit key={`limit ${restores}`} services={services} />
      <Backup services={services} />
      <Restore
        services={services}
        onRestored={(details) => {
          setRestores((before) => before + 1);
          if (details) setReplaced(({ times }) => ({ details, times: times + 1 }));
        }}
      />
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
      <MissingParts missing={check.missing} />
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
