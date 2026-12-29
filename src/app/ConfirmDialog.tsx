import { useEffect, useId, useRef, type ReactNode } from 'react';
import { ErrorMessage } from './parts.tsx';
import { useAction } from './use-action.ts';

interface Props {
  title: string;
  /** What will happen, such as "Ana will be deleted. This cannot be undone." */
  children: ReactNode;
  /** The name of the button that does it, such as "Delete". */
  confirmLabel: string;
  /** The name of the button that does nothing. */
  cancelLabel?: string;
  action: () => Promise<void>;
  /** Called after cancelling and after success. Stop showing the dialog then. */
  onClose: () => void;
}

/**
 * Asks before doing something that matters. Show it only while it is needed.
 * The browser keeps the keyboard focus inside, closes it with Escape and returns the focus.
 */
export function ConfirmDialog({
  title,
  children,
  confirmLabel,
  cancelLabel = 'Cancel',
  action,
  onClose,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => dialog.current?.showModal(), []);
  const close = () => dialog.current?.close();
  // Unlike `busy`, this is already up to date when the dialog closes right after the action.
  const running = useRef(false);
  const { run, busy, error } = useAction(async () => {
    running.current = true;
    try {
      await action();
    } finally {
      running.current = false;
    }
    close();
  });

  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      // Escape must not hide the result of something that is already happening. Browsers allow
      // stopping it only once in a row, so a dialog that closes anyway is opened again.
      onCancel={(event) => {
        if (running.current) event.preventDefault();
      }}
      onClose={() => {
        if (running.current) dialog.current?.showModal();
        else onClose();
      }}
    >
      <h2 id={titleId}>{title}</h2>
      <div>{children}</div>
      {error !== undefined && <ErrorMessage error={error} />}
      <div className="buttons">
        {/* Cancel comes first, so that it has the focus when the dialog opens. */}
        <button type="button" disabled={busy} onClick={close}>
          {cancelLabel}
        </button>
        <button type="button" aria-disabled={busy} onClick={() => void run()}>
          {confirmLabel}
        </button>
      </div>
    </dialog>
  );
}
