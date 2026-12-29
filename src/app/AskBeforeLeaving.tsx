import { ConfirmDialog } from './ConfirmDialog.tsx';
import { discardChanges, keepEditing, useIsLeaving } from './leaving.ts';

/** The question for every screen that uses useUnsavedChanges(). The panel shows it once. */
export function AskBeforeLeaving() {
  if (!useIsLeaving()) return null;
  return (
    <ConfirmDialog
      title="Discard your changes?"
      cancelLabel="Keep editing"
      confirmLabel="Discard changes"
      action={discardChanges}
      onClose={keepEditing}
    >
      Your changes are not saved yet.
    </ConfirmDialog>
  );
}
