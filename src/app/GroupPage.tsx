import { useCallback, useRef, useState } from 'react';
import type { CustomerStore } from '../modules/contacts/customers.ts';
import {
  deleteGroup,
  renameGroup,
  type Group,
  type GroupServices,
  type SaveGroupResult,
} from '../modules/groups/groups.ts';
import { ConfirmDialog } from './ConfirmDialog.tsx';
import { customerCount, PAGE_SIZE, withNextPage, type Loaded } from './customer-pages.ts';
import { CustomerList } from './CustomerList.tsx';
import { GroupForm } from './GroupForm.tsx';
import { EmptyState } from './parts.tsx';
import { ShowMore } from './ShowMore.tsx';
import { useAction } from './use-action.ts';
import { useTask } from './use-task.ts';
import { Waiting } from './Waiting.tsx';

const LIST = '#/groups';

export function GroupPage({ services, id }: { services: GroupServices; id: string }) {
  const { groups, customers } = services;
  const load = useCallback(async () => {
    // Counting comes first, because only it reliably reports that the free limit is used up.
    const total = await customers.countInGroup(id);
    const [group, firstPage] = await Promise.all([
      groups.get(id),
      customers.listInGroup(id, PAGE_SIZE),
    ]);
    return { group, members: { total, customers: firstPage } };
  }, [groups, customers, id]);
  const { outcome, retry } = useTask(load);
  if (outcome.status !== 'done') return <Waiting outcome={outcome} retry={retry} />;
  const { group, members } = outcome.value;
  return (
    <>
      {group ? (
        <OneGroup services={services} loaded={group} members={members} reload={retry} />
      ) : (
        <p>This group does not exist.</p>
      )}
      <p>
        <a href={LIST}>Back to Groups</a>
      </p>
    </>
  );
}

interface OneGroupProps {
  services: GroupServices;
  loaded: Group;
  members: Loaded;
  reload: () => void;
}

function OneGroup({ services, loaded, members, reload }: OneGroupProps) {
  const { id } = loaded;
  const [savedName, setSavedName] = useState(loaded.name);
  const [typed, setTyped] = useState(loaded.name);
  const [result, setResult] = useState<SaveGroupResult>();
  const [deleting, setDeleting] = useState(false);
  /** True from the start of a delete until it has succeeded. */
  const unfinished = useRef(false);
  const action = useAction(async () => {
    setResult(undefined);
    const renamed = await renameGroup(services, id, typed);
    setResult(renamed);
    if (renamed.status !== 'saved') return;
    setSavedName(renamed.group.name);
    setTyped(renamed.group.name);
  });

  return (
    <>
      <h2>{savedName}</h2>
      <Members store={services.customers} id={id} loaded={members} />
      <h2>Rename or delete</h2>
      <GroupForm
        name={typed}
        onType={setTyped}
        action={action}
        submitLabel="Rename"
        result={result}
        saved={(name) => `The group is now called ${name}.`}
      />
      <p>
        <button
          type="button"
          onClick={() => {
            setResult(undefined);
            action.forgetError();
            setDeleting(true);
          }}
        >
          Delete group
        </button>
      </p>
      {deleting && (
        <ConfirmDialog
          title="Delete group?"
          confirmLabel="Delete"
          action={async () => {
            unfinished.current = true;
            await deleteGroup(services, id);
            unfinished.current = false;
            // The Back button must not return to a group that is gone.
            window.location.replace(LIST);
          }}
          onClose={() => {
            setDeleting(false);
            // Some customers may already be out of the group.
            if (unfinished.current) reload();
          }}
        >
          {savedName} will be deleted. This cannot be undone. Its customers are not deleted.
        </ConfirmDialog>
      )}
    </>
  );
}

function Members({ store, id, loaded }: { store: CustomerStore; id: string; loaded: Loaded }) {
  const [shown, setShown] = useState(loaded);
  const { total, customers } = shown;
  if (customers.length === 0) {
    return (
      <EmptyState>
        This group has no customers yet. To add one, open her page in{' '}
        <a href="#/customers">Customers</a>.
      </EmptyState>
    );
  }
  return (
    <>
      <p>{customerCount(total)}</p>
      <CustomerList customers={customers} />
      {customers.length < total && (
        <ShowMore
          loadPage={() => store.listInGroup(id, PAGE_SIZE, customers.at(-1))}
          onMore={(more) => setShown(withNextPage(shown, more))}
        />
      )}
    </>
  );
}
