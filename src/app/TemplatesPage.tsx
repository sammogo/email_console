import { useCallback, useState } from 'react';
import { sortByName } from '../modules/groups/groups.ts';
import {
  copyTemplate,
  newTemplateId,
  type Template,
  type TemplateServices,
} from '../modules/templates/templates.ts';
import { ConfirmDialog } from './ConfirmDialog.tsx';
import { EXAMPLES } from './ExamplesPage.tsx';
import { EmptyState, ErrorMessage } from './parts.tsx';
import { useAction } from './use-action.ts';
import { useIsOpen } from './use-is-open.ts';
import { useTask } from './use-task.ts';
import { Waiting } from './Waiting.tsx';

export function TemplatesPage({ services }: { services: TemplateServices }) {
  const { templates } = services;
  const { outcome, retry } = useTask(useCallback(() => templates.list(), [templates]));
  if (outcome.status !== 'done') return <Waiting outcome={outcome} retry={retry} />;
  return <TemplateList services={services} loaded={outcome.value} />;
}

function TemplateList({ services, loaded }: { services: TemplateServices; loaded: Template[] }) {
  const [templates, setTemplates] = useState(() => sortByName(loaded));
  return (
    <>
      <p>
        <a href="#/templates/new">New template</a>
      </p>
      <p>
        <a href={EXAMPLES}>Start from an example</a>
      </p>
      {templates.length === 0 ? (
        <EmptyState>
          There are no templates yet. Create the first one with one of the links above.
        </EmptyState>
      ) : (
        <ul className="list" aria-label="Templates">
          {templates.map((template) => (
            <TemplateRow
              key={template.id}
              services={services}
              template={template}
              onDeleted={() => setTemplates(templates.filter(({ id }) => id !== template.id))}
            />
          ))}
        </ul>
      )}
    </>
  );
}

interface RowProps {
  services: TemplateServices;
  template: Template;
  onDeleted: () => void;
}

function TemplateRow({ services, template, onDeleted }: RowProps) {
  const { id, name, subject } = template;
  // It stays the same, so that copying again after a lost reply does not make a second copy.
  const [copyId] = useState(() => newTemplateId(services.randomBytes));
  const [isGone, setIsGone] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const isOpen = useIsOpen();
  const copying = useAction(async () => {
    const copy = await copyTemplate(services, id, copyId);
    if (!copy) setIsGone(true);
    else if (isOpen.current) window.location.hash = `#/templates/${copy.id}`;
  });

  return (
    <li>
      <a href={`#/templates/${id}`}>
        <div>{name}</div>
        <div>{subject}</div>
      </a>
      <div className="buttons">
        <button
          type="button"
          aria-label={`Copy ${name}`}
          aria-disabled={copying.busy}
          onClick={() => void copying.run()}
        >
          Copy
        </button>
        <button
          type="button"
          aria-label={`Delete ${name}`}
          onClick={() => {
            copying.forgetError();
            setDeleting(true);
          }}
        >
          Delete
        </button>
      </div>
      {copying.error !== undefined && <ErrorMessage error={copying.error} />}
      {isGone && (
        <p role="alert" className="error">
          Nothing was copied. This template was deleted on another device.
        </p>
      )}
      {deleting && (
        <ConfirmDialog
          title="Delete template?"
          confirmLabel="Delete"
          action={async () => {
            await services.templates.remove(id);
            onDeleted();
          }}
          onClose={() => setDeleting(false)}
        >
          {name} will be deleted. This cannot be undone.
        </ConfirmDialog>
      )}
    </li>
  );
}
