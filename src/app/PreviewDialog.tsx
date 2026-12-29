import { useEffect, useId, useRef } from 'react';
import type { TemplatePicture } from '../modules/templates/pictures.ts';
import type { TemplateContent } from '../modules/templates/templates.ts';
import { EmailPreview, type PreviewServices } from './EmailPreview.tsx';

interface Props {
  services: PreviewServices;
  /** The address of the signed-in owner. */
  account: string;
  template: TemplateContent;
  pictures: TemplatePicture[];
  /** Stop showing the dialog then. */
  onClose: () => void;
}

/** Shows the preview on top of a screen, which keeps everything that is typed in it. */
export function PreviewDialog({ services, account, template, pictures, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => dialog.current?.showModal(), []);
  return (
    <dialog ref={dialog} className="wide" aria-labelledby={titleId} onClose={onClose}>
      <h2 id={titleId}>Preview</h2>
      <div className="buttons">
        <button type="button" onClick={() => dialog.current?.close()}>
          Close preview
        </button>
      </div>
      <EmailPreview services={services} account={account} template={template} pictures={pictures} />
    </dialog>
  );
}
