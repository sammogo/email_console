import { useState } from 'react';
import type { Customer, CustomerStore } from '../modules/contacts/customers.ts';
import type { Group } from '../modules/groups/groups.ts';
import { ChangedElsewhere } from './ChangedElsewhere.tsx';
import { ErrorMessage } from './parts.tsx';
import { useAction } from './use-action.ts';

interface Props {
  store: CustomerStore;
  customer: Customer;
  /** All groups. An ID at the customer that is not among them belongs to a deleted group. */
  groups: Group[];
}

/** Shows every group with a checkbox. Each change is saved at once. */
export function GroupChoices({ store, customer, groups }: Props) {
  /** Set when this page turns out to be out of date. */
  const [changed, setChanged] = useState<{ current: Customer | undefined } | 'group-missing'>();
  const change = async (groupId: string, isMember: boolean): Promise<boolean> => {
    setChanged(undefined);
    const status = await store.setInGroup(customer, groupId, isMember);
    if (status === 'saved') return true;
    setChanged(
      status === 'group-missing'
        ? status
        : { current: await store.withLinkCode(customer.linkCode) },
    );
    return false;
  };

  return (
    <>
      <h2>Groups</h2>
      {groups.length === 0 ? (
        <p>
          There are no groups yet. <a href="#/groups">Create a group</a>
        </p>
      ) : (
        <ul className="list" aria-label="Groups">
          {groups.map(({ id, name }) => (
            <GroupChoice
              key={id}
              name={name}
              loaded={customer.groupIds?.includes(id) ?? false}
              change={(isMember) => change(id, isMember)}
            />
          ))}
        </ul>
      )}
      {changed === 'group-missing' ? (
        <p role="alert" className="error">
          Nothing was saved. This group was deleted on another device.
        </p>
      ) : (
        changed && <ChangedElsewhere current={changed.current} />
      )}
    </>
  );
}

interface ChoiceProps {
  name: string;
  loaded: boolean;
  /** Returns false when nothing was saved. */
  change: (isMember: boolean) => Promise<boolean>;
}

function GroupChoice({ name, loaded, change }: ChoiceProps) {
  const [isMember, setIsMember] = useState(loaded);
  const { run, busy, error } = useAction(async () => {
    // Shows the choice at once, and takes it back when it was not saved.
    setIsMember(!isMember);
    let saved = false;
    try {
      saved = await change(!isMember);
    } finally {
      if (!saved) setIsMember(isMember);
    }
  });
  return (
    <li>
      <label className="choice">
        <input
          type="checkbox"
          checked={isMember}
          aria-disabled={busy}
          onChange={() => void run()}
        />
        {name}
      </label>
      {error !== undefined && <ErrorMessage error={error} />}
    </li>
  );
}
