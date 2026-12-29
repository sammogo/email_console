import { useState } from 'react';
import type { Customer, CustomerStore } from '../modules/contacts/customers.ts';
import { changeGroup, type Group, type GroupReport } from '../modules/groups/groups.ts';
import { customerCount } from './customer-pages.ts';
import { ErrorMessage } from './parts.tsx';
import { useAction } from './use-action.ts';
import type { Selection } from './use-selection.ts';

interface Props {
  store: CustomerStore;
  selection: Selection;
  /** Undefined while no group is chosen. */
  group: Group | undefined;
  /** True to add the selected customers to the group, and false to remove them from it. */
  isMember: boolean;
  /** Receives the customers who are now in the group, or now out of it. */
  onDone?: (customers: Customer[]) => void;
}

interface Result {
  groupName: string;
  report: GroupReport<Customer>;
}

/** The button that changes a group, with the result below it. Only unfinished ones stay selected. */
export function ChangeGroup({ store, selection, group, isMember, onDone }: Props) {
  const [result, setResult] = useState<Result>();
  const selected = [...selection.customers.values()];
  const { run, busy } = useAction(async () => {
    if (!group || selected.length === 0) return;
    setResult(undefined);
    const report = await changeGroup({ customers: store }, selected, group.id, isMember);
    const done = [...report.changed, ...report.unchanged];
    selection.remove([...done, ...report.missing]);
    setResult({ groupName: group.name, report });
    onDone?.(done);
  });
  const label = isMember ? 'Add to group' : 'Remove from group';
  return (
    <>
      <button
        type="button"
        // Not `disabled`, because the pressed button would then lose the keyboard focus.
        aria-disabled={busy || !group || selected.length === 0 || selection.isReading}
        onClick={() => {
          if (!selection.isReading) void run();
        }}
      >
        {label}
      </button>
      {busy && <p role="status">Saving… Keep this page open.</p>}
      {result && <ResultText {...result} isMember={isMember} label={label} />}
    </>
  );
}

const were = (count: number) => `${customerCount(count)} ${count === 1 ? 'was' : 'were'}`;

function ResultText({
  groupName,
  report: { changed, unchanged, missing, rest, problem },
  isMember,
  label,
}: Result & { isMember: boolean; label: string }) {
  if (problem === 'group-missing') {
    return (
      <p role="alert" className="error">
        The group {groupName} was deleted on another device, so nobody is in it. The customers are
        still selected.
      </p>
    );
  }
  return (
    <>
      {problem && (
        <ErrorMessage error={problem.error} unknown="Something went wrong. Please try again." />
      )}
      <p role="status">
        {were(changed.length)} {isMember ? 'added to' : 'removed from'} {groupName}.
        {unchanged.length > 0 &&
          ` ${were(unchanged.length)} ${isMember ? 'already in it' : 'not in it any more'}.`}
        {problem && ` Still selected: ${customerCount(rest.length)}. Press “${label}” to continue.`}
      </p>
      {missing.length > 0 && (
        <p role="alert" className="error">
          {were(missing.length)} skipped, because they were deleted or got another email address on
          another device: {firstAddresses(missing)}. Reload the page to see the current list.
        </p>
      )}
    </>
  );
}

const MOST_ADDRESSES = 5;

function firstAddresses(customers: Customer[]): string {
  const more = customers.length - MOST_ADDRESSES;
  const addresses = customers.slice(0, MOST_ADDRESSES).map(({ email }) => email);
  return addresses.join(', ') + (more > 0 ? ` and ${more} more` : '');
}
