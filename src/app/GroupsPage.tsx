import { useCallback, useState } from 'react';
import {
  createGroup,
  groupsWithSizes,
  sortByName,
  type GroupServices,
  type SaveGroupResult,
  type SizedGroup,
} from '../modules/groups/groups.ts';
import { customerCount } from './customer-pages.ts';
import { GroupForm } from './GroupForm.tsx';
import { EmptyState } from './parts.tsx';
import { useAction } from './use-action.ts';
import { useTask } from './use-task.ts';
import { Waiting } from './Waiting.tsx';

export function GroupsPage({ services }: { services: GroupServices }) {
  const { groups, customers } = services;
  const load = useCallback(() => groupsWithSizes({ groups, customers }), [groups, customers]);
  const { outcome, retry } = useTask(load);
  if (outcome.status !== 'done') return <Waiting outcome={outcome} retry={retry} />;
  return <CreateAndList services={services} loaded={outcome.value} />;
}

function CreateAndList({ services, loaded }: { services: GroupServices; loaded: SizedGroup[] }) {
  const [groups, setGroups] = useState(loaded);
  const [name, setName] = useState('');
  const [result, setResult] = useState<SaveGroupResult>();
  const action = useAction(async () => {
    setResult(undefined);
    const created = await createGroup(services, name);
    setResult(created);
    if (created.status !== 'saved') return;
    setName('');
    setGroups(sortByName([...groups, { ...created.group, size: 0 }]));
  });

  return (
    <>
      <h2>Create a group</h2>
      <GroupForm
        name={name}
        onType={setName}
        action={action}
        submitLabel="Create group"
        result={result}
        saved={(created) => `${created} was created.`}
      />
      {groups.length === 0 ? (
        <EmptyState>There are no groups yet. Create the first one with the form above.</EmptyState>
      ) : (
        <ul className="list" aria-label="Groups">
          {groups.map((group) => (
            <li key={group.id}>
              <a href={`#/groups/${group.id}`}>
                <div>{group.name}</div>
                <div>{customerCount(group.size)}</div>
              </a>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
