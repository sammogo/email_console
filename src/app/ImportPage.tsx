import { useCallback, useState } from 'react';
import {
  checkRows,
  chooseColumns,
  MAX_FILE_ROWS,
  readCustomerFile,
  type ColumnName,
  type CustomerFile,
  type FileRefusal,
  type ProblemRow,
  type ReadyRow,
} from '../modules/contacts/customer-file.ts';
import { useTask } from './use-task.ts';
import { Waiting } from './Waiting.tsx';

const SHOWN_ROWS = 20;
const FIELDS: { name: ColumnName; label: string }[] = [
  { name: 'email', label: 'Email address' },
  { name: 'firstName', label: 'First name' },
  { name: 'lastName', label: 'Last name' },
  { name: 'status', label: 'Status' },
];

const REFUSALS: Record<Exclude<FileRefusal['status'], 'open-quote'>, string> = {
  'too-large': 'This file is larger than 5 MB. Split it into smaller files.',
  'not-text':
    'This is not a CSV file. In your spreadsheet program, save the list as “CSV UTF-8” and choose that file.',
  empty: 'This file is empty.',
  'only-headings': 'This file has headings, but no customers below them.',
  'too-many-rows': `This file has more than ${MAX_FILE_ROWS.toLocaleString('en-US')} rows. Split it into smaller files.`,
};

/** Checks a file with customers. The file stays in the browser, and nothing is saved. */
export function ImportPage() {
  const [chosen, setChosen] = useState<{ file: File; turn: number }>();
  return (
    <>
      <p>
        Choose a CSV file with your customers. The first row must hold the headings. You can check
        everything here first, and nothing is saved.
      </p>
      <label className="field">
        Customer file (CSV)
        <input
          type="file"
          // Otherwise the browser ignores the same file after its mistakes were corrected.
          onClick={(event) => {
            event.currentTarget.value = '';
          }}
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) setChosen((last) => ({ file, turn: (last?.turn ?? 0) + 1 }));
          }}
        />
      </label>
      {chosen && <OpenedFile key={chosen.turn} source={chosen.file} />}
      <p>
        <a href="#/customers">Back to Customers</a>
      </p>
    </>
  );
}

function OpenedFile({ source }: { source: File }) {
  const { outcome, retry } = useTask(useCallback(() => readCustomerFile(source), [source]));
  if (outcome.status !== 'done') return <Waiting outcome={outcome} retry={retry} />;
  const result = outcome.value;
  return (
    <>
      <h2>{source.name}</h2>
      {result.status === 'opened' ? (
        <Preview file={result.file} />
      ) : (
        <p role="alert" className="error">
          {result.status === 'open-quote'
            ? `A quotation mark (") in row ${result.row} is never closed, so the rows after it cannot be read. Correct that row and choose the file again.`
            : REFUSALS[result.status]}
        </p>
      )}
    </>
  );
}

/** Tells columns with the same heading, or without one, apart. */
const columnLabel = (heading: string, index: number, headings: string[]) => {
  if (!heading) return `Column ${index + 1}`;
  const unique = headings.indexOf(heading) === headings.lastIndexOf(heading);
  return unique ? heading : `${heading} (column ${index + 1})`;
};
const count = (rows: number, one: string, many: string) =>
  `${rows.toLocaleString('en-US')} ${rows === 1 ? one : many}`;

function Preview({ file }: { file: CustomerFile }) {
  const [columns, setColumns] = useState(() => chooseColumns(file.headings));
  const { ready, problems } = checkRows(file, columns);
  return (
    <>
      {file.unreadable && (
        <p role="alert" className="error">
          Some letters in this file could not be read. They are shown as “�”. In your spreadsheet
          program, save the list as “CSV UTF-8” and choose that file.
        </p>
      )}
      <fieldset>
        <legend>Columns in your file</legend>
        {FIELDS.map(({ name, label }) => (
          <label key={name} className="field">
            {label}
            <select
              value={columns[name] ?? ''}
              onChange={({ target: { value } }) =>
                setColumns({ ...columns, [name]: value === '' ? undefined : Number(value) })
              }
            >
              <option value="">{name === 'email' ? 'Choose a column' : 'Not in this file'}</option>
              {file.headings.map((heading, index) => (
                <option key={index} value={index}>
                  {columnLabel(heading, index, file.headings)}
                </option>
              ))}
            </select>
          </label>
        ))}
      </fieldset>
      {columns.email === undefined ? (
        <p role="status">Choose the column that holds the email addresses.</p>
      ) : (
        <>
          <p role="status">
            {count(ready.length, 'row is ready.', 'rows are ready.')}{' '}
            {count(problems.length, 'row has a problem.', 'rows have a problem.')}
          </p>
          {problems.length > 0 && <Problems rows={problems} />}
          {ready.length > 0 && <ReadyRows rows={ready} />}
        </>
      )}
    </>
  );
}

const REASONS: Record<ProblemRow['reason'], (email: string) => string> = {
  'too-many-fields': () =>
    'There are more fields than headings. Check this row for an extra comma or semicolon.',
  'no-address': () => 'There is no email address.',
  'invalid-address': (email) => `“${email.trim()}” is not a complete email address.`,
  'name-too-long': () => 'A name can have up to 100 characters.',
};

function Problems({ rows }: { rows: ProblemRow[] }) {
  return (
    <>
      <h3>Rows with a problem</h3>
      <p>The row numbers are the same as in a spreadsheet program.</p>
      <ul className="list" aria-label="Rows with a problem">
        {rows.map(({ number, reason, email }) => (
          <li key={number}>
            Row {number}: {REASONS[reason](email)}
          </li>
        ))}
      </ul>
    </>
  );
}

function ReadyRows({ rows }: { rows: ReadyRow[] }) {
  return (
    <>
      <h3>Rows that are ready</h3>
      {rows.length > SHOWN_ROWS && <p>These are the first {SHOWN_ROWS}.</p>}
      {/* On a phone the table scrolls sideways, which must also work with a keyboard. */}
      <div className="scroll" role="region" aria-label="Rows that are ready" tabIndex={0}>
        <table>
          <thead>
            <tr>
              <th scope="col">Row</th>
              {FIELDS.map(({ name, label }) => (
                <th key={name} scope="col">
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, SHOWN_ROWS).map((row) => (
              <tr key={row.number}>
                <td>{row.number}</td>
                {FIELDS.map(({ name }) => (
                  <td key={name}>{row[name]}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
