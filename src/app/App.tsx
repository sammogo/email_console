import type { Services } from '../adapters/connect.ts';
import { ApprovedOnly } from './ApprovedOnly.tsx';
import { Panel } from './Panel.tsx';
import { FrontPage } from './parts.tsx';
import { useKeptFocus } from './use-kept-focus.ts';
import { useTask } from './use-task.ts';
import { Waiting } from './Waiting.tsx';

export function App({ connect }: { connect: () => Promise<Services> }) {
  useKeptFocus();
  const { outcome, retry } = useTask(connect);
  if (outcome.status !== 'done') {
    return (
      <FrontPage>
        <Waiting outcome={outcome} retry={retry} />
      </FrontPage>
    );
  }
  const services = outcome.value;
  return (
    <ApprovedOnly access={services.access}>
      {(address) => <Panel address={address} services={services} />}
    </ApprovedOnly>
  );
}
