import { useEffect, useRef, useState } from 'react';
import type { Campaign, ConfirmedCampaign, StatusStore } from '../modules/campaigns/campaigns.ts';
import { controlCampaign, mayControl, type Control } from '../modules/campaigns/control.ts';
import { remaining } from '../modules/campaigns/counts.ts';
import { ConfirmDialog } from './ConfirmDialog.tsx';
import { ErrorMessage } from './parts.tsx';
import { useAction } from './use-action.ts';

const NOT_DONE: Record<Control, string> = {
  pause: 'The campaign was not paused',
  resume: 'The campaign was not resumed',
  cancel: 'The campaign was not cancelled',
};

function reasonOf(now: Campaign['status'] | undefined): string {
  if (now === 'finished') return 'it is already finished';
  if (now === 'cancelled') return 'it was cancelled, perhaps on another device';
  return 'its status has changed';
}

interface Props {
  store: StatusStore;
  campaign: ConfirmedCampaign;
  /** Then nobody knows how many customers are left. */
  isDamaged: boolean;
}

/**
 * Pauses, resumes or cancels a campaign, and says what that means. A run can be sending one email at
 * the moment when she presses a button, so no text here says that nothing leaves any more.
 */
export function CampaignControls({ store, campaign: { id, status, counts }, isDamaged }: Props) {
  const [isAsking, setIsAsking] = useState(false);
  const [refused, setRefused] = useState<{
    control: Control;
    now: Campaign['status'] | undefined;
  }>();
  const section = useRef<HTMLElement>(null);
  const hasPressed = useRef(false);
  const control = async (wanted: Control) => {
    hasPressed.current = true;
    setRefused(undefined);
    const result = await controlCampaign(store, id, wanted);
    if (result.status === 'refused') setRefused({ control: wanted, now: result.now });
  };
  const { run, busy, error, forgetError } = useAction(control);
  useEffect(() => {
    // The button that she pressed is gone, so nothing has the focus any more.
    if (!hasPressed.current || document.activeElement !== document.body) return;
    section.current?.focus();
    hasPressed.current = false;
  }, [status, refused, isAsking]);

  const mayCancel = mayControl(status, 'cancel');
  if (status === 'finished' && !refused) return null;
  const button = (wanted: Control, label: string) =>
    mayControl(status, wanted) && (
      <button
        key={wanted}
        type="button"
        aria-disabled={busy}
        onClick={(event) => {
          // The second click of a double click would hit the button that has just appeared here.
          if (event.detail < 2) void run(wanted);
        }}
      >
        {label}
      </button>
    );
  return (
    <section aria-label="Pause or cancel" ref={section} tabIndex={-1}>
      {status === 'paused' && (
        <p className="warning">
          This campaign is paused. No other email is started until you press “Resume”. If an email
          was just being sent when you paused, that one can still arrive.
        </p>
      )}
      {status === 'cancelled' && (
        <p className="warning">
          This campaign was cancelled, which cannot be undone.
          {!isDamaged && ` ${whoMisses(remaining(counts))}`} If an email was just being sent at that
          moment, that one can still arrive, and the numbers then change.
        </p>
      )}
      {refused && (
        <p role="alert" className="error">
          {NOT_DONE[refused.control]}, because {reasonOf(refused.now)}.
        </p>
      )}
      {error !== undefined && <ErrorMessage error={error} />}
      {mayCancel && (
        <div className="buttons">
          {button('pause', 'Pause')}
          {button('resume', 'Resume')}
          <button
            type="button"
            onClick={() => {
              forgetError();
              setRefused(undefined);
              setIsAsking(true);
            }}
          >
            Cancel
          </button>
        </div>
      )}
      {isAsking && mayCancel && (
        <ConfirmDialog
          title="Cancel this campaign?"
          confirmLabel="Cancel campaign"
          cancelLabel="Keep campaign"
          action={() => control('cancel')}
          onClose={() => setIsAsking(false)}
        >
          <p>
            {isDamaged
              ? 'Everybody who is still waiting will not get this email.'
              : whoMisses(remaining(counts))}{' '}
            This cannot be undone.
          </p>
          <p>If an email is being sent right now, that one can still arrive.</p>
        </ConfirmDialog>
      )}
    </section>
  );
}

function whoMisses(count: number): string {
  if (count === 0) return 'Nobody was waiting for this email any more.';
  const customers = count === 1 ? '1 customer' : `${count.toLocaleString('en-US')} customers`;
  return `${customers} will not get this email.`;
}
