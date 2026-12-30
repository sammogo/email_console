import { useCallback, useEffect, useState } from 'react';
import {
  makeBackup,
  MAX_RECORDS,
  type BackupServices,
  type LeftOutCampaign,
} from '../modules/backup/backup.ts';
import type { CustomerStore } from '../modules/contacts/customers.ts';
import { offerFile, type OfferedFile } from './offer-file.ts';
import { ErrorMessage } from './parts.tsx';
import { useAction } from './use-action.ts';
import { useIsOpen } from './use-is-open.ts';
import { useTask } from './use-task.ts';

export type BackupPartServices = BackupServices & {
  customers: Pick<CustomerStore, 'hasOpenErasures'>;
};

interface ReadyFile extends OfferedFile {
  name: string;
  leftOut: LeftOutCampaign[];
  hasOpenErasures: boolean;
}

/** Makes a file with all data in the browser, and saves it on this device. */
export function Backup({ services }: { services: BackupPartServices }) {
  const { customers } = services;
  const isOpen = useIsOpen();
  // When this cannot be read, it says nothing. The file itself is checked again.
  const { outcome } = useTask(useCallback(() => customers.hasOpenErasures(), [customers]));
  const [file, setFile] = useState<ReadyFile>();
  const [tooMany, setTooMany] = useState<number>();
  const { run, busy, error } = useAction(async () => {
    setFile(undefined);
    setTooMany(undefined);
    const result = await makeBackup(services, () => isOpen.current);
    if (result.status === 'too-large') setTooMany(result.records);
    if (result.status !== 'ready') return;
    const { fileName: name, parts, leftOut, hasOpenErasures } = result;
    setFile({ ...offerFile(name, parts), name, leftOut, hasOpenErasures });
  });
  useEffect(() => () => file?.forget(), [file]);

  return (
    <section aria-label="Backup">
      <h2>Backup</h2>
      <p>
        Save a copy of your data in one file on this device, in case something goes wrong. Sending
        accounts, test emails and the list of people who may sign in are not in it.
      </p>
      <p className="warning">
        The file contains customer data, such as names and email addresses. Keep it in a safe place.
      </p>
      <p>
        A backup uses part of today’s free limit. If you have a lot of data, make only one a day.
      </p>
      {!file && outcome.status === 'done' && outcome.value && (
        <p className="warning">
          You deleted a customer, and her name and address are still being removed from your
          campaigns. A backup can still contain them. Wait 10 minutes before you download it.
        </p>
      )}
      <button type="button" aria-disabled={busy} onClick={() => void run()}>
        Download backup
      </button>
      {busy && (
        <p role="status">Making the backup. This can take a few minutes. Keep this page open.</p>
      )}
      {error !== undefined && (
        <>
          <ErrorMessage error={error} />
          <p>No file was made. Your data did not change.</p>
        </>
      )}
      {tooMany !== undefined && (
        <p role="alert" className="error">
          No file was made, because you have too much data for one backup. It can hold{' '}
          {MAX_RECORDS.toLocaleString('en-US')} records. You have {tooMany.toLocaleString('en-US')},
          even without the recipients of finished campaigns. Your data did not change. Ask the
          person who set up the Email Console for help.
        </p>
      )}
      {file && <Ready file={file} />}
    </section>
  );
}

function Ready({ file: { name, address, leftOut, hasOpenErasures } }: { file: ReadyFile }) {
  return (
    <>
      <p role="status">The backup is ready. Look for {name} in the downloads of this device.</p>
      <p>
        <a href={address} download={name}>
          Save the file again
        </a>
      </p>
      {hasOpenErasures && (
        <p className="warning">
          This file can still contain the name and address of a customer you deleted. Wait 10
          minutes, download a new backup, and then delete this file.
        </p>
      )}
      {leftOut.length > 0 && (
        <>
          <p>
            Not everything fits into one backup. The file does not say who received these older
            campaigns:
          </p>
          <ul aria-label="Campaigns without recipients">
            {leftOut.map(({ id, name: campaign, confirmedAt }) => (
              <li key={id}>
                {campaign || 'Campaign without a name'}
                {confirmedAt &&
                  `, confirmed on ${confirmedAt.toLocaleDateString('en-US', { dateStyle: 'long' })}`}
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}
