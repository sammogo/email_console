import type { SaveGroupResult } from '../modules/groups/groups.ts';
import { ErrorMessage } from './parts.tsx';
import type { Action } from './use-action.ts';

interface Props {
  name: string;
  onType: (name: string) => void;
  /** Runs when the form is sent. */
  action: Action;
  submitLabel: string;
  result: SaveGroupResult | undefined;
  /** What to say after saving. */
  saved: (name: string) => string;
}

const REASONS = {
  'empty-name': 'Please type a name for the group.',
  'name-too-long': 'A group name can have up to 60 characters.',
  taken: 'There is already a group with this name.',
  missing: 'Nothing was saved. This group was deleted on another device.',
};

/** The field for creating and for renaming a group. */
export function GroupForm({ name, onType, action, submitLabel, result, saved }: Props) {
  const { run, busy, error } = action;
  return (
    <form
      autoComplete="off"
      onSubmit={(event) => {
        event.preventDefault();
        void run();
      }}
    >
      <label className="field">
        Group name
        <input
          type="text"
          value={name}
          // What is typed while saving would be lost afterwards.
          readOnly={busy}
          onChange={(event) => onType(event.target.value)}
        />
      </label>
      <button type="submit" aria-disabled={busy}>
        {submitLabel}
      </button>
      {error !== undefined && <ErrorMessage error={error} />}
      {result &&
        (result.status === 'saved' ? (
          <p role="status">{saved(result.group.name)}</p>
        ) : (
          <p role="alert" className="error">
            {REASONS[result.status]}
          </p>
        ))}
    </form>
  );
}
