import { useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { TemplatePicture } from '../modules/templates/pictures.ts';
import {
  changeTemplate,
  createTemplate,
  newTemplateId,
  type Template,
  type TemplateContent,
  type TemplateProblem,
  type TemplateServices,
} from '../modules/templates/templates.ts';
import type { PreviewServices } from './EmailPreview.tsx';
import { useUnsavedChanges } from './leaving.ts';
import { ErrorMessage } from './parts.tsx';
import { PreviewDialog } from './PreviewDialog.tsx';
import { TemplatePictures } from './TemplatePictures.tsx';
import { TemplateProblems } from './TemplateProblems.tsx';
import { useAction } from './use-action.ts';
import { useIsOpen } from './use-is-open.ts';
import { usePictures } from './use-pictures.ts';

export type EditorServices = TemplateServices & PreviewServices;

interface Props {
  services: EditorServices;
  /** The address of the signed-in owner. */
  account: string;
  /** The saved template to change. Without it, saving makes a new template. */
  id?: string;
  /** What the fields hold at first. */
  start: TemplateContent;
  /** The pictures at first. Without it, there are none. */
  startPictures?: TemplatePicture[];
  /** Saves a new template, and can do more in the same step. */
  create?: typeof changeTemplate;
  /** Called after saving. Leave the editor then. */
  onSaved: (template: Template) => void;
  /** Where "Cancel" goes. */
  cancelAddress: string;
}

const NAMES = [
  { name: 'firstName', button: 'First name', fallback: 'If the first name is missing' },
  { name: 'lastName', button: 'Last name', fallback: 'If the last name is missing' },
  { name: 'fullName', button: 'Full name', fallback: 'If the full name is missing' },
] as const;

/** Writes a new template or changes a saved one. It works at any address. */
export function TemplateEditor({
  services,
  account,
  id,
  start,
  startPictures = [],
  create = createTemplate,
  onSaved,
  cancelAddress,
}: Props) {
  const makeNew = () => ({ id: newTemplateId(services.randomBytes), isNew: true });
  // A new template keeps its ID, so that saving again after a lost reply does not make a second one.
  const [target, setTarget] = useState(() => (id ? { id, isNew: false } : makeNew()));
  const [typed, setTyped] = useState(start);
  const pictures = usePictures(services.pictures, startPictures);
  const [problems, setProblems] = useState<TemplateProblem[]>([]);
  const [finished, setFinished] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const textBox = useRef<HTMLTextAreaElement>(null);
  const isOpen = useIsOpen();
  /** Another device deleted the template, so its text is only here. */
  const deleted = id !== undefined && target.isNew;
  const isChanged = JSON.stringify(typed) !== JSON.stringify(start);
  useUnsavedChanges(!finished && (deleted || isChanged || pictures.isChanged));

  const { run, busy, error } = useAction(async () => {
    setProblems([]);
    const save = target.isNew ? create : changeTemplate;
    const result = await save(services, target.id, typed, pictures.list);
    if (result.status === 'refused') setProblems(result.problems);
    else if (result.status === 'missing') setTarget(makeNew());
    else {
      // Leaving must not ask any more. If she was already on her way out, this closes the editor.
      flushSync(() => setFinished(true));
      if (isOpen.current) onSaved(result.template);
    }
  });

  const type = (change: Partial<TemplateContent>) => {
    setTyped({ ...typed, ...change });
    // They may not be true for the new text.
    setProblems([]);
  };
  /** What every field has in common. */
  const field = (name: Exclude<keyof TemplateContent, 'fallbacks'>) => ({
    value: typed[name],
    // What is typed while saving would be lost afterwards.
    readOnly: busy,
    onChange: (event: { target: { value: string } }) => type({ [name]: event.target.value }),
  });
  const insert = (added: string) => {
    if (busy) return;
    const box = textBox.current!;
    const { value, selectionStart, selectionEnd } = box;
    // The new text must be there before the cursor can stand after the field. Phones show their
    // keyboard only when the focus comes directly from the press.
    flushSync(() =>
      type({ text: value.slice(0, selectionStart) + added + value.slice(selectionEnd) }),
    );
    box.focus();
    box.setSelectionRange(selectionStart + added.length, selectionStart + added.length);
  };

  return (
    <>
      <form
        // The browser's own check has other messages.
        noValidate
        autoComplete="off"
        onSubmit={(event) => {
          event.preventDefault();
          if (pictures.isReadyToSave()) void run();
        }}
      >
        <label className="field">
          Template name
          <input type="text" {...field('name')} />
        </label>
        <label className="field">
          Subject
          <input type="text" {...field('subject')} />
        </label>
        <label className="field">
          Heading (optional)
          <input type="text" {...field('heading')} />
        </label>
        <label className="field">
          Text
          <textarea ref={textBox} rows={12} {...field('text')} />
        </label>
        <p>A blank line starts a new paragraph.</p>
        <div role="group" aria-label="Insert a name in the text">
          <p>Insert the customer&apos;s name in the text:</p>
          <div className="buttons">
            {NAMES.map(({ name, button }) => (
              <button
                key={name}
                type="button"
                aria-disabled={busy}
                onClick={() => insert(`{{${name}}}`)}
              >
                {button}
              </button>
            ))}
          </div>
        </div>
        <fieldset>
          <legend>When a name is missing</legend>
          <p>These words are used instead. They can be empty.</p>
          {NAMES.map(({ name, fallback }) => (
            <label key={name} className="field">
              {fallback}
              <input
                type="text"
                value={typed.fallbacks[name]}
                readOnly={busy}
                onChange={(event) =>
                  type({ fallbacks: { ...typed.fallbacks, [name]: event.target.value } })
                }
              />
            </label>
          ))}
        </fieldset>
        <fieldset>
          <legend>Button</legend>
          <p>Leave both empty for an email without a button.</p>
          <label className="field">
            Button label (optional)
            <input type="text" {...field('buttonLabel')} />
          </label>
          <label className="field">
            Button address (optional)
            <input type="url" {...field('buttonUrl')} />
          </label>
        </fieldset>
        <TemplatePictures
          pictures={pictures}
          saving={busy}
          // They may not be true for the changed pictures.
          onChange={() => setProblems([])}
        />
        {deleted && (
          <p role="alert" className="error">
            Nothing was saved, because this template was deleted on another device. What you typed
            is still here. You can save it as a new template.
          </p>
        )}
        {problems.length > 0 && <TemplateProblems problems={problems} />}
        {error !== undefined && <ErrorMessage error={error} />}
        <div className="buttons">
          <button type="submit" aria-disabled={busy || pictures.preparing}>
            {deleted ? 'Save as a new template' : 'Save'}
          </button>
          <button type="button" onClick={() => setPreviewing(true)}>
            Preview
          </button>
        </div>
        <p>
          <a href={cancelAddress}>Cancel</a>
        </p>
      </form>
      {/* Outside the form, because the preview has a form for searching. */}
      {previewing && (
        <PreviewDialog
          services={services}
          account={account}
          template={typed}
          pictures={pictures.list}
          onClose={() => setPreviewing(false)}
        />
      )}
    </>
  );
}
