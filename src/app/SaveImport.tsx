import type { ImportReport } from '../modules/contacts/import-customers.ts';
import type { CombinedCustomer } from '../modules/suppression/same-address.ts';
import { ErrorMessage } from './parts.tsx';
import type { Import } from './use-import.ts';

/** How many rows say "Unsubscribed" outside the status column, and the names of those columns. */
export interface Elsewhere {
  rows: number;
  columns: string[];
}

interface Props {
  saving: Import;
  customers: CombinedCustomer[];
  /** The addresses that the file blocks. */
  unsubscribed: ReadonlySet<string>;
  /** False when the owner chose no status column, so that the file may block too few addresses. */
  hasStatus: boolean;
  elsewhere: Elsewhere;
  /** False while an address still needs a choice. */
  ready: boolean;
}

/** The button that saves a checked file, with the progress and the result below it. */
export function SaveImport(props: Props) {
  const { saving, customers, unsubscribed, hasStatus, elsewhere, ready } = props;
  const { start, busy, report } = saving;
  const notes = [
    !hasStatus && 'status-note',
    elsewhere.rows > 0 && 'elsewhere-note',
    !report && 'import-note',
  ].filter(Boolean);
  return (
    <>
      {!hasStatus && (
        <p id="status-note" className="error">
          No status column is chosen. If your file says who unsubscribed, choose that column first.
          Otherwise they could get emails again.
        </p>
      )}
      {elsewhere.rows > 0 && (
        <p id="elsewhere-note" className="error">
          {elsewhere.rows === 1 ? '1 row says' : `${number(elsewhere.rows)} rows say`}{' '}
          “Unsubscribed” in a column that is not chosen as the status:{' '}
          {elsewhere.columns.map((name) => `“${name}”`).join(', ')}. This does not block anyone. If
          it is about emails, choose that column as the status or correct the file.
        </p>
      )}
      {unsubscribed.size > 0 && (
        <p>
          {unsubscribed.size === 1
            ? '1 address in this file has the status “Unsubscribed”. The import blocks it, which cannot be undone.'
            : `${number(unsubscribed.size)} addresses in this file have the status “Unsubscribed”. The import blocks them, which cannot be undone.`}
        </p>
      )}
      <button
        type="button"
        disabled={!ready}
        aria-disabled={busy}
        aria-describedby={notes.join(' ') || undefined}
        onClick={() => void start(customers, unsubscribed)}
      >
        Import customers
      </button>
      {report ? (
        <>
          {report.failure && <ErrorMessage error={report.failure.error} />}
          <p role="status">{reportText(report, busy)}</p>
        </>
      ) : (
        <p id="import-note">Nothing is saved until you press “Import customers”.</p>
      )}
    </>
  );
}

const number = (value: number) => value.toLocaleString('en-US');

function reportText(report: ImportReport, busy: boolean) {
  const finished = `${number(report.finished)} of ${number(report.total)} addresses`;
  if (busy) return `Importing… ${finished} are done. Keep this page open.`;
  const counts = `${number(report.added)} added, ${number(report.updated)} updated, ${number(report.unchanged)} unchanged`;
  return report.failure
    ? `The import stopped. ${finished} were saved: ${counts}. You can import the same file again to save the rest. Nobody will be added twice.`
    : `Import finished: ${counts}.`;
}
