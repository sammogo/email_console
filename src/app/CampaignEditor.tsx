import { useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import {
  changeDraft,
  createDraft,
  deletedParts,
  draftProblem,
  isReadyForReview,
  newCampaignId,
  type DraftContent,
  type DraftProblem,
  type DraftServices,
} from '../modules/campaigns/drafts.ts';
import type { Audience, RecipientServices } from '../modules/campaigns/recipients.ts';
import type { Group } from '../modules/groups/groups.ts';
import type { CustomerKey } from '../modules/suppression/do-not-send.ts';
import type { Template, TemplateStore } from '../modules/templates/templates.ts';
import { ChooseCustomers } from './ChooseCustomers.tsx';
import { CountRecipients } from './CountRecipients.tsx';
import { useUnsavedChanges } from './leaving.ts';
import { ErrorMessage } from './parts.tsx';
import { useAction } from './use-action.ts';
import { useIsOpen } from './use-is-open.ts';
import { useSelection } from './use-selection.ts';

export type EditorServices = DraftServices & RecipientServices & { templates: TemplateStore };

interface Props {
  services: EditorServices;
  /** The address of the signed-in owner. */
  account: string;
  /** The saved draft to change. Without it, saving makes a new one. */
  id?: string;
  /** What is filled in at first. */
  start: DraftContent;
  /** What there is to choose from, in the order to show it. */
  choices: { customerTotal: number; templates: Template[]; groups: Group[] };
  /** Called after saving. Leave the editor then. */
  onSaved: () => void;
  /** Called instead after "Review" saved the draft with this ID. */
  onReview: (id: string) => void;
  /** Where "Cancel" goes. */
  cancelAddress: string;
}

type Mode = 'everyone' | 'groups' | 'customers';

const MODES: { mode: Mode; label: string }[] = [
  { mode: 'everyone', label: 'Everyone' },
  { mode: 'groups', label: 'Groups' },
  { mode: 'customers', label: 'Selected customers' },
];
const PROBLEMS: Record<DraftProblem, string> = {
  'name-too-long': 'The name is too long. It can have at most 100 characters.',
  'too-many-customers':
    'You can select at most 1,500 customers. Choose “Everyone” or a group to reach more.',
};

function modeOf({ everyone, groupIds, customerIds }: Audience): Mode | undefined {
  if (everyone) return 'everyone';
  if (customerIds.length > 0) return 'customers';
  return groupIds.length > 0 ? 'groups' : undefined;
}

const keysOf = ({ customerIds, linkCodes }: Audience): CustomerKey[] =>
  customerIds.map((id, index) => ({ id, linkCode: linkCodes[index]! }));

/** Fills in a new campaign or changes a saved draft. It works at any address. */
export function CampaignEditor({
  services,
  account,
  id,
  start,
  choices: { customerTotal, templates, groups: loadedGroups },
  onSaved,
  onReview,
  cancelAddress,
}: Props) {
  const makeNew = () => ({ id: newCampaignId(services.randomBytes), isNew: true });
  // A new draft keeps its ID, so that saving again after a lost reply does not make a second one.
  const [target, setTarget] = useState(() => (id ? { id, isNew: false } : makeNew()));
  const [name, setName] = useState(start.name);
  const [templateId, setTemplateId] = useState(start.templateId);
  const [mode, setMode] = useState(() => modeOf(start.audience));
  const [groupIds, setGroupIds] = useState(start.audience.groupIds);
  const [excludedIds, setExcludedIds] = useState(start.audience.excludedGroupIds);
  const selection = useSelection(keysOf(start.audience));
  const [groups, setGroups] = useState(loadedGroups);
  const [finished, setFinished] = useState(false);
  const isOpen = useIsOpen();
  /** Where the pressed button leads after saving. */
  const leave = useRef<(id: string) => void>(onSaved);

  // Sorted by ID and then by link code, so that choosing the same again is not a change.
  const selected =
    mode === 'customers'
      ? [...selection.customers.keys()].sort().map((key) => selection.customers.get(key)!)
      : [];
  const content: DraftContent = {
    name,
    templateId,
    audience: {
      everyone: mode === 'everyone',
      groupIds: mode === 'groups' ? groupIds.toSorted() : [],
      customerIds: selected.map((one) => one.id),
      linkCodes: selected.map((one) => one.linkCode),
      excludedGroupIds: excludedIds.toSorted(),
    },
  };
  const current = JSON.stringify(content);
  const [atStart] = useState(current);
  /** Another device deleted or confirmed the draft, so these changes are only here. */
  const isGone = id !== undefined && target.isNew;
  useUnsavedChanges(!finished && (isGone || current !== atStart));

  const problem = draftProblem(content);
  const deleted = deletedParts(content, { templates, groups });
  const isReady = !isGone && isReadyForReview(content, { templates, groups });

  const { run, busy, error } = useAction(async () => {
    const result = target.isNew
      ? await createDraft(services, { id: target.id, createdBy: account }, content)
      : await changeDraft(services, target.id, content);
    if (result === 'missing') setTarget(makeNew());
    else if (result === 'saved') {
      // Leaving must not ask any more. If she was already on her way out, this closes the editor.
      flushSync(() => setFinished(true));
      if (isOpen.current) leave.current(target.id);
    }
    // Any other result is a problem that is already shown.
  });
  const saveAnd = (next: (id: string) => void) => {
    if (busy || selection.isReading) return;
    leave.current = next;
    void run();
  };

  const exists = (groupId: string) => groups.some((group) => group.id === groupId);
  const removeDeletedGroups = () => {
    setGroupIds(groupIds.filter(exists));
    setExcludedIds(excludedIds.filter(exists));
  };

  // Not a form, because the search for customers is one, and a form cannot hold another.
  return (
    <>
      <label className="field">
        Campaign name
        <input
          type="text"
          autoComplete="off"
          value={name}
          // What is typed while saving would be lost afterwards.
          readOnly={busy}
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      <p>Only you see this name. It is not in the email.</p>

      {templates.length === 0 ? (
        <p>
          There are no templates yet. <a href="#/templates">Go to Templates</a>
        </p>
      ) : (
        <label className="field">
          Template
          <select
            value={deleted.template ? '' : templateId}
            disabled={busy}
            onChange={(event) => setTemplateId(event.target.value)}
          >
            <option value="">Choose a template</option>
            {templates.map((template) => (
              <option key={template.id} value={template.id}>
                {template.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {deleted.template && (
        <p role="alert" className="error">
          The template of this campaign was deleted. Choose another one.
        </p>
      )}

      {customerTotal === 0 && (
        <p>
          There are no customers yet. <a href="#/customers">Go to Customers</a>
        </p>
      )}
      <fieldset disabled={busy}>
        <legend>Recipients</legend>
        {MODES.map((option) => (
          <label key={option.mode} className="choice">
            <input
              type="radio"
              name="recipients"
              checked={mode === option.mode}
              onChange={() => {
                // Reading all customers must not hold up "Everyone" or "Groups".
                selection.cancelReading();
                setMode(option.mode);
              }}
            />
            {option.label}
          </label>
        ))}
        {mode === 'groups' &&
          (groups.length === 0 ? (
            <p>
              There are no groups yet. <a href="#/groups">Go to Groups</a>
            </p>
          ) : (
            <GroupList
              label="Groups to send to"
              groups={groups}
              chosen={groupIds}
              onChange={setGroupIds}
            />
          ))}
        {mode === 'customers' && customerTotal > 0 && (
          <ChooseCustomers store={services.customers} total={customerTotal} selection={selection} />
        )}
      </fieldset>
      {groups.length > 0 && (
        <fieldset disabled={busy}>
          <legend>Leave out groups (optional)</legend>
          <p>Nobody in these groups receives the campaign.</p>
          <GroupList
            label="Groups to leave out"
            groups={groups}
            chosen={excludedIds}
            onChange={setExcludedIds}
          />
        </fieldset>
      )}
      {(deleted.chosenGroup || deleted.excludedGroup) && (
        <div role="alert" className="error">
          {deleted.chosenGroup && <p>A group that you chose for this campaign was deleted.</p>}
          {deleted.excludedGroup && (
            <p>
              A group that you left out was deleted. Its former members could now receive this
              campaign.
            </p>
          )}
          <p>Check the recipients, and then remove the deleted groups from this campaign.</p>
          <button type="button" disabled={busy} onClick={removeDeletedGroups}>
            Remove deleted groups
          </button>
        </div>
      )}

      <CountRecipients
        services={services}
        audience={content.audience}
        isWaiting={selection.isReading}
        onMissingGroups={(missing) =>
          setGroups((before) => before.filter((group) => !missing.includes(group.id)))
        }
      />

      {isGone && (
        <p role="alert" className="error">
          Nothing was saved, because this draft was deleted or confirmed on another device. Your
          choices are still here. You can save them as a new campaign.
        </p>
      )}
      {problem && (
        <p role="alert" className="error">
          {PROBLEMS[problem]}
        </p>
      )}
      {error !== undefined && <ErrorMessage error={error} />}
      <div className="buttons">
        {/* Both wait while the selection is about to change, and keep the keyboard focus. */}
        <button
          type="button"
          aria-disabled={busy || selection.isReading}
          onClick={() => saveAnd(onSaved)}
        >
          {isGone ? 'Save as a new campaign' : 'Save'}
        </button>
        <button
          type="button"
          // Too many customers can be selected while it has the focus, so a problem only blocks it.
          disabled={!isReady && !problem}
          aria-disabled={!isReady || busy || selection.isReading}
          onClick={() => {
            // It saves first, so that the review shows what is on this screen.
            if (isReady) saveAnd(onReview);
          }}
        >
          Review
        </button>
      </div>
      {!isReady && <p>To review the campaign, fill in its name, template and recipients.</p>}
      <p>
        <a href={cancelAddress}>Cancel</a>
      </p>
    </>
  );
}

interface GroupListProps {
  label: string;
  groups: Group[];
  chosen: string[];
  onChange: (groupIds: string[]) => void;
}

function GroupList({ label, groups, chosen, onChange }: GroupListProps) {
  return (
    <ul className="list" aria-label={label}>
      {groups.map(({ id, name }) => (
        <li key={id}>
          <label className="choice">
            <input
              type="checkbox"
              checked={chosen.includes(id)}
              onChange={(event) =>
                onChange(
                  event.target.checked ? [...chosen, id] : chosen.filter((one) => one !== id),
                )
              }
            />
            {name}
          </label>
        </li>
      ))}
    </ul>
  );
}
