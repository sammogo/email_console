import { ConfirmDialog } from './ConfirmDialog.tsx';
import { discardChanges, keepEditing, useLeaving, type Leaving } from './leaving.ts';

const QUESTIONS: Record<Leaving, { title: string; stay: string; leave: string; text: string }> = {
  changes: {
    title: 'Discard your changes?',
    stay: 'Keep editing',
    leave: 'Discard changes',
    text: 'Your changes are not saved yet.',
  },
  restore: {
    title: 'Stop restoring?',
    stay: 'Keep restoring',
    leave: 'Stop and leave',
    text: 'Your backup is not completely restored yet. What was restored stays, and you can restore the same file again later to add the rest.',
  },
};

/** The question for every screen that uses useUnsavedChanges(). The panel shows it once. */
export function AskBeforeLeaving() {
  const leaving = useLeaving();
  if (!leaving) return null;
  const { title, stay, leave, text } = QUESTIONS[leaving];
  return (
    <ConfirmDialog
      title={title}
      cancelLabel={stay}
      confirmLabel={leave}
      action={discardChanges}
      onClose={keepEditing}
    >
      {text}
    </ConfirmDialog>
  );
}
