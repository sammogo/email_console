import { useEffect, useRef, useState } from 'react';
import {
  planRestore,
  type RestorePlan,
  type RestoreServices,
} from '../modules/backup/plan-restore.ts';
import { openBackup, type OpenedFile } from '../modules/backup/read-backup.ts';
import { summarize, type RestoreSummary } from '../modules/backup/restore-summary.ts';
import { restore, type RestoreResult } from '../modules/backup/restore.ts';
import type { BusinessDetails } from '../modules/campaigns/business-details.ts';
import { useUnsavedChanges } from './leaving.ts';
import { ErrorMessage } from './parts.tsx';
import { ShownSummary } from './RestoreSummary.tsx';
import { useAction } from './use-action.ts';
import { useIsOpen } from './use-is-open.ts';

const REFUSALS: Record<Exclude<OpenedFile['status'], 'opened'>, string> = {
  'other-file':
    'This is not a backup of the Email Console. Choose a file whose name starts with “email-console-backup”.',
  'newer-format':
    'This backup was made with a newer version of the Email Console. Reload this page and try again.',
  damaged:
    'This backup is damaged or was changed, so it cannot be restored. Download it again if you can, or choose another backup.',
};

interface Props {
  services: RestoreServices;
  /** Called after something was saved, with the new business details when they changed. */
  onRestored: (business: BusinessDetails | undefined) => void;
}

/** Brings the data of a backup file back, after the owner has seen what will change. */
export function Restore({ services, onRestored }: Props) {
  const isOpen = useIsOpen();
  const isWanted = () => isOpen.current;
  const [refusal, setRefusal] = useState<string>();
  const [ready, setReady] = useState<{ plan: RestorePlan; summary: RestoreSummary }>();
  const [finished, setFinished] = useState(0);
  const [result, setResult] = useState<RestoreResult>();
  const message = useRef<HTMLDivElement>(null);

  const checking = useAction(async (file: File) => {
    setRefusal(undefined);
    setReady(undefined);
    setResult(undefined);
    const opened = await openBackup(file, services.sha256);
    if (opened.status !== 'opened') {
      setRefusal(REFUSALS[opened.status]);
      return;
    }
    const plan = await planRestore(services, opened.backup, isWanted);
    if (plan) setReady({ plan, summary: summarize(plan) });
  });
  const restoring = useAction(async (plan: RestorePlan) => {
    setFinished(0);
    const outcome = await restore(services, plan, isWanted, (now) => setFinished(now.finished));
    if (outcome.status === 'stopped') return;
    setResult(outcome);
    setReady(undefined);
    onRestored(outcome.business);
  });
  const { busy } = restoring;
  useUnsavedChanges(busy, 'restore');
  // The button that was pressed is gone, so nothing has the focus any more.
  useEffect(() => {
    if (result) message.current?.focus();
  }, [result]);

  return (
    <section aria-label="Restore from backup">
      <h2>Restore from backup</h2>
      <p>
        Bring back your data from a backup file on this device. First you see what will change, and
        nothing changes before you confirm it.
      </p>
      <label className="field">
        Backup file
        <input
          type="file"
          accept=".json,application/json"
          disabled={checking.busy || busy}
          // Otherwise the browser ignores the same file when it is chosen again.
          onClick={(event) => {
            event.currentTarget.value = '';
          }}
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void checking.run(file);
          }}
        />
      </label>
      {checking.busy && (
        <p role="status">Checking the backup. This can take a few minutes. Nothing changes yet.</p>
      )}
      {checking.error !== undefined && (
        <>
          <ErrorMessage error={checking.error} />
          <p>The backup could not be compared with your data. Nothing was changed.</p>
        </>
      )}
      {refusal && (
        <p role="alert" className="error">
          {refusal} Nothing was changed.
        </p>
      )}
      {ready && (
        <>
          <ShownSummary summary={ready.summary} />
          {ready.summary.writes > 0 && (
            <div className="buttons">
              <button type="button" disabled={busy} onClick={() => setReady(undefined)}>
                Cancel
              </button>
              <button
                type="button"
                aria-disabled={busy}
                onClick={() => void restoring.run(ready.plan)}
              >
                Restore this backup
              </button>
            </div>
          )}
          {busy && (
            <p role="status">
              Restoring… {number(Math.min(finished, ready.summary.writes))} of{' '}
              {number(ready.summary.writes)} records are done. Keep this page open.
            </p>
          )}
        </>
      )}
      {result && (
        <div ref={message} tabIndex={-1}>
          <Result result={result} />
        </div>
      )}
    </section>
  );
}

const number = (value: number) => value.toLocaleString('en-US');

function Result({ result }: { result: RestoreResult }) {
  if (result.status !== 'failed') return <p role="status">The backup was restored.</p>;
  return (
    <>
      <ErrorMessage error={result.error} />
      <p>
        The restore stopped before the end. What was restored stays, and nobody who unsubscribed can
        get emails because of it. Choose the same file again to restore the rest. Nothing will be
        there twice.
      </p>
    </>
  );
}
