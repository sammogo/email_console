import type { Services } from '../adapters/connect.ts';
import { pageTitle } from '../shared/page-title.ts';
import { ApprovedOnly } from './ApprovedOnly.tsx';
import { useTask } from './use-task.ts';
import { Waiting } from './Waiting.tsx';

export function App({ connect }: { connect: () => Promise<Services> }) {
  const { outcome, retry } = useTask(connect);
  return (
    <main>
      <h1>{pageTitle()}</h1>
      {outcome.status === 'done' ? (
        <ApprovedOnly access={outcome.value.access}>
          {(address) => <Panel address={address} services={outcome.value} />}
        </ApprovedOnly>
      ) : (
        <Waiting failed={outcome.status === 'failed'} retry={retry} />
      )}
    </main>
  );
}

function Panel({ address, services }: { address: string; services: Services }) {
  return (
    <>
      <p>Signed in as {address}</p>
      <button type="button" onClick={() => void services.access.signOut()}>
        Sign out
      </button>
    </>
  );
}
