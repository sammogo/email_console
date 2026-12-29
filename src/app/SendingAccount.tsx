import { useCallback, useEffect, useRef, useState } from 'react';
import {
  remainingInPaused,
  remainingInRunning,
  type CampaignStore,
} from '../modules/campaigns/counts.ts';
import {
  chooseSender,
  loadSendingAccounts,
  type ChooseResult,
  type Sender,
  type SenderServices,
  type SendingAccounts,
} from '../modules/sending/sending-account.ts';
import { ConfirmDialog } from './ConfirmDialog.tsx';
import { EmptyState, ErrorMessage } from './parts.tsx';
import { useAction } from './use-action.ts';
import { useTask } from './use-task.ts';
import { Waiting } from './Waiting.tsx';

export type SendingAccountServices = SenderServices & { campaigns: CampaignStore };

const REFUSED = {
  'not-connected': 'This account was not chosen, because it is not connected any more.',
  'not-responding': 'This account was not chosen, because it is not responding any more.',
};
const nameOf = ({ email }: Sender) => email || 'Unknown address';

/** Shows which connected Gmail account sends, and lets the owner choose another one. */
export function SendingAccount({ services }: { services: SendingAccountServices }) {
  const { senders, clock } = services;
  const load = useCallback(() => loadSendingAccounts({ senders, clock }), [senders, clock]);
  const { outcome, retry } = useTask(load);
  return (
    <section aria-label="Sending account">
      <h2>Sending account</h2>
      {outcome.status === 'done' ? (
        <ChooseAccount services={services} loaded={outcome.value} />
      ) : (
        <Waiting outcome={outcome} retry={retry} />
      )}
    </section>
  );
}

function ChooseAccount({
  services,
  loaded,
}: {
  services: SendingAccountServices;
  loaded: SendingAccounts;
}) {
  const [{ accounts, check }, setSending] = useState(loaded);
  const [asking, setAsking] = useState<Asking>();
  const [result, setResult] = useState<{ status: ChooseResult['status']; sender: Sender }>();
  const pressed = useRef<Sender>(undefined);
  const ask = useAction(async () => {
    const sender = pressed.current!;
    setResult(undefined);
    const [running, paused] = await Promise.all([
      remainingInRunning(services.campaigns),
      remainingInPaused(services.campaigns),
    ]);
    setAsking({ sender, running, paused });
  });
  const choose = async (sender: Sender) => {
    const { status, sending } = await chooseSender(services, sender.id);
    setSending(sending);
    setResult({ status, sender });
  };

  const message = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    // The button that opened the dialog is gone, so nothing has the focus any more.
    if (!asking && document.activeElement === document.body) message.current?.focus();
  }, [asking]);

  return (
    <>
      {accounts.length === 0 && (
        <EmptyState>
          <p>No Gmail account is connected, so nothing can be sent.</p>
          <p>
            The person who set up the Email Console connects an account once, by hand. After that,
            it appears here by itself.
          </p>
        </EmptyState>
      )}
      {check.status !== 'ready' && (accounts.length > 0 || check.status !== 'none-chosen') && (
        <div className="error">
          <p>{check.reason}</p>
          <p>{check.nextStep}</p>
        </div>
      )}
      {accounts.length > 0 && (
        <ul className="list" aria-label="Connected Gmail accounts">
          {accounts.map(({ sender, chosen, responding }) => (
            <li key={sender.id}>
              <p>{nameOf(sender)}</p>
              {chosen && (
                <p>
                  <strong>Sends your emails</strong>
                </p>
              )}
              {!responding && <p>Not responding</p>}
              {!chosen && responding && (
                <div className="buttons">
                  <button
                    type="button"
                    aria-label={`Choose ${sender.email}`}
                    aria-disabled={ask.busy}
                    onClick={() => {
                      pressed.current = sender;
                      void ask.run();
                    }}
                  >
                    Choose
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {ask.error !== undefined && <ErrorMessage error={ask.error} />}
      {result &&
        (result.status === 'chosen' ? (
          <p role="status" ref={message} tabIndex={-1}>
            Your emails now come from {result.sender.email}.
          </p>
        ) : (
          <p role="alert" className="error" ref={message} tabIndex={-1}>
            {REFUSED[result.status]}
          </p>
        ))}
      {asking && (
        <ConfirmDialog
          title="Send from this account?"
          confirmLabel="Send from this account"
          action={() => choose(asking.sender)}
          onClose={() => setAsking(undefined)}
        >
          <p>Your emails will come from {asking.sender.email}.</p>
          <StillToSend {...asking} />
        </ConfirmDialog>
      )}
    </>
  );
}

interface Asking {
  sender: Sender;
  /** How many emails the running and the paused campaigns still have to send. */
  running: number;
  paused: number;
}

function StillToSend({ sender: { email }, running, paused }: Asking) {
  if (running === 0 && paused === 0) return null;
  const limit =
    'The daily limit does not start again, because it counts the emails of all accounts together.';
  return (
    <>
      {paused > 0 && (
        <p>
          {paused === 1
            ? `1 email belongs to a paused campaign. If you resume it, the email will also come from ${email}.`
            : `${paused.toLocaleString('en-US')} emails belong to paused campaigns. If you resume them, these emails will also come from ${email}.`}{' '}
          {running === 0 && limit}
        </p>
      )}
      {running > 0 && (
        <p>
          {running === 1
            ? `1 email is still waiting to be sent. It will also come from ${email}.`
            : `${running.toLocaleString('en-US')} emails are still waiting to be sent. These ${running.toLocaleString('en-US')} will also come from ${email}.`}{' '}
          {limit}
        </p>
      )}
    </>
  );
}
