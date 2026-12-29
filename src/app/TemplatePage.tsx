import { useCallback } from 'react';
import {
  EMPTY_TEMPLATE,
  type TemplateContent,
  type TemplateServices,
} from '../modules/templates/templates.ts';
import { TemplateEditor } from './TemplateEditor.tsx';
import { useTask } from './use-task.ts';
import { Waiting } from './Waiting.tsx';

const LIST = '#/templates';
/** Leaves this page for good, so that the Back button does not return to an old form. */
const backToList = () => window.location.replace(LIST);

interface NewProps {
  services: TemplateServices;
  /** An example to start from. Without it, the fields are empty. */
  start?: TemplateContent;
}

export function NewTemplatePage({ services, start = EMPTY_TEMPLATE }: NewProps) {
  return (
    <TemplateEditor services={services} start={start} onSaved={backToList} cancelAddress={LIST} />
  );
}

export function EditTemplatePage({ services, id }: { services: TemplateServices; id: string }) {
  const { templates } = services;
  const { outcome, retry } = useTask(
    useCallback(() => templates.getWithPictures(id), [templates, id]),
  );
  if (outcome.status !== 'done') return <Waiting outcome={outcome} retry={retry} />;
  return outcome.value ? (
    <TemplateEditor
      services={services}
      id={id}
      start={outcome.value.template}
      startPictures={outcome.value.pictures}
      onSaved={backToList}
      cancelAddress={LIST}
    />
  ) : (
    <>
      <p>This template does not exist.</p>
      <p>
        <a href={LIST}>Back to Templates</a>
      </p>
    </>
  );
}
