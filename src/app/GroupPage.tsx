import { useCallback, useRef, useState } from 'react';
import type { Customer, CustomerStore } from '../modules/contacts/customers.ts';
import {
  deleteGroup,
  renameGroup,
  type Group,
  type GroupServices,
  type SaveGroupResult,
} from '../modules/groups/groups.ts';
import { ChangeGroup } from './ChangeGroup.tsx';
import { ConfirmDialog } from './ConfirmDialog.tsx';
import { customerCount, PAGE_SIZE, readAll, withNextPage, type Loaded } from './customer-pages.ts';
import { CustomerList } from './CustomerList.tsx';
import { GroupForm } from './GroupForm.tsx';
import { EmptyState } from './parts.tsx';
import { SelectCustomers } from './SelectCustomers.tsx';
import { ShowMore } from './ShowMore.tsx';
import { useAction } from './use-action.ts';
import { useIsOpen } from './use-is-open.ts';
import { useSelection } from './use-selection.ts';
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
  const isOpen = useIsOpen();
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
      <Members store={services.customers} group={{ id, name: savedName }} loaded={members} />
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
            if (isOpen.current) window.location.replace(LIST);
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

interface MembersProps {
  store: CustomerStore;
  group: Group;
  loaded: Loaded;
}

interface ShownMembers extends Loaded {
  /**
   * All members, as soon as they were read. When that was during a removal, the removed ones can
   * already be missing here, so subtracting them from the total could count them twice.
   */
  everyone?: Customer[] | undefined;
}

function Members({ store, group, loaded }: MembersProps) {
  const [{ total, customers }, setShown] = useState<ShownMembers>(loaded);
  const selection = useSelection();
  const showMore = (more: Customer[]) =>
    setShown((shown) => {
      // Customers were removed meanwhile, and this page can still contain them.
      if (shown.customers !== customers) return shown;
      const next = withNextPage(shown, more);
      return { ...next, everyone: more.length < PAGE_SIZE ? next.customers : shown.everyone };
    });
  const takeOut = (removed: Customer[]) => {
    const ids = new Set(removed.map(({ id }) => id));
    const staying = (before: Customer[]) => before.filter(({ id }) => !ids.has(id));
    setShown((shown) => {
      const everyone = shown.everyone && staying(shown.everyone);
      return {
        total: everyone ? everyone.length : shown.total - removed.length,
        customers: staying(shown.customers),
        everyone,
      };
    });
  };
  return (
    <>
      {/* It stays when the last customer was removed, because it shows the result. */}
      {loaded.customers.length > 0 && (
        <SelectCustomers
          selection={selection}
          loadAll={() => readAll((limit, after) => store.listInGroup(group.id, limit, after))}
          // This is more up to date than the first count.
          onLoaded={(all) => setShown((shown) => ({ ...shown, total: all.length, everyone: all }))}
        >
          <ChangeGroup
            store={store}
            selection={selection}
            group={group}
            isMember={false}
            onDone={takeOut}
          />
        </SelectCustomers>
      )}
      {customers.length === 0 && total === 0 ? (
        <EmptyState>
          This group has no customers. To add some, select them in{' '}
          <a href="#/customers">Customers</a>.
        </EmptyState>
      ) : (
        <>
          <p>{customerCount(total)}</p>
          {customers.length > 0 && <CustomerList customers={customers} selection={selection} />}
          {customers.length < total && (
            <ShowMore
              loadPage={() => store.listInGroup(group.id, PAGE_SIZE, customers.at(-1))}
              onMore={showMore}
            />
          )}
        </>
      )}
    </>
  );
}
