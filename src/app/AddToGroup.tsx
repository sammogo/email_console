import { useState } from 'react';
import type { CustomerStore } from '../modules/contacts/customers.ts';
import type { Group } from '../modules/groups/groups.ts';
import { ChangeGroup } from './ChangeGroup.tsx';
import type { Selection } from './use-selection.ts';

interface Props {
  store: CustomerStore;
  groups: Group[];
  selection: Selection;
}

/** Puts the selected customers in a group that the owner chooses. */
export function AddToGroup({ store, groups, selection }: Props) {
  const [groupId, setGroupId] = useState('');
  if (groups.length === 0) {
    return (
      <p>
        There are no groups yet. <a href="#/groups">Create a group</a>
      </p>
    );
  }
  return (
    <>
      <label className="field">
        Group
        <select value={groupId} onChange={(event) => setGroupId(event.target.value)}>
          <option value="">Choose a group</option>
          {groups.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <ChangeGroup
        store={store}
        selection={selection}
        group={groups.find(({ id }) => id === groupId)}
        isMember={true}
      />
    </>
  );
}
