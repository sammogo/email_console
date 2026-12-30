import { useCallback, useState } from 'react';
import {
  RESULTS_PER_READ,
  type ConfirmedCampaign,
  type RecipientResult,
  type ResultStatus,
  type StatusStore,
} from '../modules/campaigns/campaigns.ts';
import { remaining } from '../modules/campaigns/counts.ts';
import { nameAndAddress } from './EmailPreview.tsx';
import { reasonText, RESULT_TEXTS } from './outcome-texts.ts';
import { ShowMore } from './ShowMore.tsx';
import { useTask } from './use-task.ts';
import { Waiting } from './Waiting.tsx';

interface Props {
  store: StatusStore;
  campaign: ConfirmedCampaign;
}

/** The numbers of a campaign. Those with a problem open the customers and their reasons. */
export function CampaignProgress({ store, campaign: { id, status: now, counts } }: Props) {
  const result = (status: ResultStatus) => (
    <Result store={store} id={id} status={status} count={counts[status]} />
  );
  return (
    <ul className="list progress" aria-label="Progress">
      <li>{counts.sent.toLocaleString('en-US')} sent</li>
      <li>{result('failed')}</li>
      <li>{result('uncertain')}</li>
      <li>{result('skipped')}</li>
      <li>
        {remaining(counts).toLocaleString('en-US')}{' '}
        {/* "Remaining" would sound as if they still get it. */}
        {now === 'cancelled' ? 'cancelled' : 'remaining'}
      </li>
    </ul>
  );
}

interface ResultProps {
  store: StatusStore;
  /** The ID of the campaign. */
  id: string;
  status: ResultStatus;
  count: number;
}

function Result({ store, id, status, count }: ResultProps) {
  /** The number for which the list was read, or nothing while it is closed. */
  const [readFor, setReadFor] = useState<number>();
  const isOpen = readFor !== undefined;
  const label = `${count.toLocaleString('en-US')} ${status}`;
  if (count === 0) return label;
  return (
    <details open={isOpen}>
      <summary
        onClick={(event) => {
          // React opens it, so that the list is read only then.
          event.preventDefault();
          setReadFor(isOpen ? undefined : count);
        }}
      >
        {label}
      </summary>
      {isOpen && (
        <>
          <p>{RESULT_TEXTS[status]}</p>
          <ResultList key={readFor} store={store} id={id} status={status} count={readFor} />
          {/* Reading it again by itself would cost up to 50 reads for each new result. */}
          {readFor !== count && (
            <div role="status">
              <p>The number has changed since this list was read.</p>
              <button type="button" onClick={() => setReadFor(count)}>
                Update the list
              </button>
            </div>
          )}
        </>
      )}
    </details>
  );
}

function ResultList(props: ResultProps) {
  const { store, id, status } = props;
  const { outcome, retry } = useTask(
    useCallback(() => store.listResults(id, status), [store, id, status]),
  );
  if (outcome.status !== 'done') return <Waiting outcome={outcome} retry={retry} />;
  return <Recipients {...props} firstPage={outcome.value} />;
}

function shownName(recipient: RecipientResult): string {
  if (recipient.isErased) return 'Deleted customer';
  return recipient.email ? nameAndAddress(recipient) : 'Unknown address';
}

function Recipients({
  store,
  id,
  status,
  count,
  firstPage,
}: ResultProps & { firstPage: RecipientResult[] }) {
  const [recipients, setRecipients] = useState(firstPage);
  const [isLastPage, setIsLastPage] = useState(firstPage.length < RESULTS_PER_READ);
  const missing = count - recipients.length;
  return (
    <>
      <ul className="list" aria-label={`Customers: ${status}`}>
        {recipients.map((recipient) => (
          <li key={recipient.id}>
            <div>{shownName(recipient)}</div>
            <div>{reasonText(status, recipient.reason)}</div>
          </li>
        ))}
      </ul>
      {missing > 0 &&
        (isLastPage ? (
          <p>Customers who could not be found: {missing.toLocaleString('en-US')}</p>
        ) : (
          <ShowMore
            loadPage={() => store.listResults(id, status, recipients.at(-1)!.id)}
            onMore={(more) => {
              setRecipients([...recipients, ...more]);
              setIsLastPage(more.length < RESULTS_PER_READ);
            }}
          />
        ))}
    </>
  );
}
