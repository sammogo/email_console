import { useState } from 'react';
import { fullName } from '../modules/contacts/customers.ts';
import type { ReadyRow } from '../modules/contacts/customer-file.ts';
import {
  applyChoices,
  combineRows,
  isConflict,
  nameKey,
  type Choice,
  type CombinedCustomer,
  type Conflict,
  type Names,
} from '../modules/suppression/same-address.ts';
import { SaveImport, type Elsewhere } from './SaveImport.tsx';
import type { Import } from './use-import.ts';

const SHOWN_CUSTOMERS = 20;
type Choices = ReadonlyMap<string, Choice>;

interface Props {
  rows: ReadyRow[];
  /** The addresses that the file blocks. Some can be in none of the rows. */
  unsubscribed: ReadonlySet<string>;
  /** Whether a status column is chosen. */
  hasStatus: boolean;
  elsewhere: Elsewhere;
  saving: Import;
}

/**
 * Shows the customers that the rows become, and asks for a name where rows disagree. The choices
 * belong to the names in these rows, so give this another `key` when the names can be different.
 */
export function CombinedRows({ rows, unsubscribed, hasStatus, elsewhere, saving }: Props) {
  const [choices, setChoices] = useState<Choices>(new Map());
  const combined = combineRows(rows);
  const conflicts = combined.filter(isConflict);
  const { customers, open } = applyChoices(combined, choices);
  const choose = (addresses: Conflict[], choice: Choice) =>
    setChoices(new Map([...choices, ...addresses.map(({ email }) => [email, choice] as const)]));
  return (
    <>
      {conflicts.length > 0 && (
        <>
          <h3>Addresses with different names</h3>
          <p>
            Each of these addresses is in several rows with different names. Choose the name to use.
            With a neutral greeting, emails to that address use no name.
          </p>
          {conflicts.map((conflict) => (
            <ConflictChoice
              key={conflict.email}
              conflict={conflict}
              chosen={choices.get(conflict.email)}
              disabled={saving.busy}
              choose={(choice) => choose([conflict], choice)}
            />
          ))}
          {/* It stays when nothing is open, so that the keyboard focus is not lost. */}
          <button
            type="button"
            aria-disabled={open.length === 0}
            onClick={() => choose(open, 'neutral')}
          >
            Neutral greeting for all remaining
          </button>
        </>
      )}
      {customers.length > 0 && <Customers customers={customers} choices={choices} />}
      {conflicts.length > 0 && <p role="status">{openText(open.length)}</p>}
      <SaveImport
        saving={saving}
        customers={customers}
        unsubscribed={unsubscribed}
        hasStatus={hasStatus}
        elsewhere={elsewhere}
        ready={open.length === 0}
      />
    </>
  );
}

const openText = (open: number) => {
  if (open === 0) return 'Every address has a choice.';
  return open === 1
    ? '1 address still needs a choice.'
    : `${open.toLocaleString('en-US')} addresses still need a choice.`;
};

/** Tells "Ana Maria" as a first name apart from "Ana" with the last name "Maria". */
function nameLabel(name: Names, names: Names[]) {
  const key = nameKey(fullName(name));
  if (names.filter((other) => nameKey(fullName(other)) === key).length === 1) return fullName(name);
  return `${fullName(name)} (first name: ${name.firstName || 'none'}, last name: ${name.lastName || 'none'})`;
}

interface ConflictProps {
  conflict: Conflict;
  chosen: Choice | undefined;
  disabled: boolean;
  choose: (choice: Choice) => void;
}

function ConflictChoice({ conflict: { email, names }, chosen, disabled, choose }: ConflictProps) {
  const options: [Choice, string][] = [
    ...names.map((name, index): [Choice, string] => [index, nameLabel(name, names)]),
    ['neutral', 'Neutral greeting'],
  ];
  return (
    <fieldset disabled={disabled}>
      <legend>{email}</legend>
      {options.map(([choice, label]) => (
        <label key={choice} className="choice">
          <input
            type="radio"
            name={email}
            checked={chosen === choice}
            onChange={() => choose(choice)}
          />
          {label}
        </label>
      ))}
    </fieldset>
  );
}

function Customers({ customers, choices }: { customers: CombinedCustomer[]; choices: Choices }) {
  const shown = customers.filter(
    ({ email }, index) => index < SHOWN_CUSTOMERS || choices.has(email),
  );
  return (
    <>
      <h3>Rows that are ready</h3>
      {customers.some(({ rows }) => rows.length > 1) && (
        <p>Rows with the same address become one customer.</p>
      )}
      {customers.length > SHOWN_CUSTOMERS && (
        <p>
          {choices.size === 0
            ? `These are the first ${SHOWN_CUSTOMERS}.`
            : `These are the first ${SHOWN_CUSTOMERS}, and all addresses with a choice.`}
        </p>
      )}
      {/* On a phone the table scrolls sideways, which must also work with a keyboard. */}
      <div className="scroll" role="region" aria-label="Rows that are ready" tabIndex={0}>
        <table>
          <thead>
            <tr>
              <th scope="col">Row</th>
              <th scope="col">Email address</th>
              <th scope="col">First name</th>
              <th scope="col">Last name</th>
              <th scope="col">Status</th>
            </tr>
          </thead>
          <tbody>
            {shown.map(({ email, rows, statuses, firstName, lastName, neutralGreeting }) => (
              <tr key={email}>
                <td>{rows.join(', ')}</td>
                <td>{email}</td>
                {neutralGreeting ? (
                  <td colSpan={2}>Neutral greeting, no name in emails</td>
                ) : (
                  <>
                    <td>{firstName}</td>
                    <td>{lastName}</td>
                  </>
                )}
                <td>{[...new Set(statuses.filter((status) => status.trim()))].join(', ')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
