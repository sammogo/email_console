import type { Services } from '../adapters/connect.ts';
import { ApprovedOnly } from './ApprovedOnly.tsx';
import { Panel } from './Panel.tsx';
import { FrontPage } from './parts.tsx';
import { useTask } from './use-task.ts';
import { Waiting } from './Waiting.tsx';

export function App({ connect }: { connect: () => Promise<Services> }) {
  const { outcome, retry } = useTask(connect);
  if (outcome.status !== 'done') {
    return (
      <FrontPage>
        <Waiting outcome={outcome} retry={retry} />
      </FrontPage>
    );
  }
  const { access } = outcome.value;
  return (
    <ApprovedOnly access={access}>
      {(address) => <Panel address={address} access={access} />}
    </ApprovedOnly>
  );
}
