import { useMemo } from 'react';
import {
  MAX_DESCRIPTION,
  MAX_FILE_MEGABYTES,
  MAX_PICTURES,
  type PicturePosition,
  type PictureRefusal,
  type TemplatePicture,
} from '../modules/templates/pictures.ts';
import { ErrorMessage } from './parts.tsx';
import { pictureAddress } from './picture-address.ts';
import type { Pictures } from './use-pictures.ts';

const ALLOWED = 'Allowed are JPEG, PNG and WebP pictures that do not move.';
const PROBLEMS: Record<PictureRefusal | 'not-added', string> = {
  'too-many': `A template can have up to ${MAX_PICTURES} pictures. Remove one before you add another.`,
  'no-file': 'Choose a picture first.',
  'too-large': `This file is larger than ${MAX_FILE_MEGABYTES} MB. Choose a smaller picture.`,
  'wrong-kind': `This file cannot be used. ${ALLOWED}`,
  animated: `Animated pictures cannot be used. ${ALLOWED}`,
  'cannot-open':
    'This picture cannot be opened. It may be damaged, or in a format that only some phones use. Save it as JPEG and choose that file.',
  'no-description': 'The picture has no description. Write what it shows.',
  'long-description': `The description is too long. It can have up to ${MAX_DESCRIPTION} characters.`,
  'field-in-description':
    'The description cannot contain a field such as {{firstName}}. Use ordinary words.',
  'not-added':
    'Nothing was saved, because the new picture is not added yet. Press “Add picture” to use it, or “Do not add” to leave it out.',
};

interface Props {
  pictures: Pictures;
  /** Nothing can be changed while the template is being saved. */
  saving: boolean;
  /** Called when a picture of the template changes. */
  onChange: () => void;
}

/** Shows the pictures of a template, and adds, changes and removes them. */
export function TemplatePictures({ pictures, saving, onChange }: Props) {
  const { draft, preparing, problem } = pictures;
  const locked = saving || preparing;
  const add = () => {
    if (!saving) void pictures.add();
  };
  return (
    <fieldset>
      <legend>Pictures</legend>
      <p>
        You can add up to {MAX_PICTURES} pictures. Each one is made small, and hidden details such
        as the place of the photo are removed.
      </p>
      {pictures.list.length > 0 && (
        <ul className="list" aria-label="Pictures">
          {pictures.list.map((picture, index) => (
            <li key={index}>
              <Shown picture={picture} />
              <label className="field">
                Description of picture {index + 1}
                <input
                  type="text"
                  value={picture.alt}
                  readOnly={saving}
                  onChange={(event) => {
                    pictures.change(index, { alt: event.target.value });
                    onChange();
                  }}
                />
              </label>
              <PlaceField
                label={`Place of picture ${index + 1}`}
                value={picture.position}
                disabled={saving}
                onChange={(position) => {
                  pictures.change(index, { position });
                  onChange();
                }}
              />
              <div className="buttons">
                <button
                  type="button"
                  aria-disabled={saving}
                  onClick={() => {
                    if (saving) return;
                    pictures.remove(index);
                    onChange();
                  }}
                >
                  Remove picture {index + 1}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <div role="group" aria-label="New picture">
        <label className="field">
          New picture (JPEG, PNG or WebP)
          <input
            key={pictures.turn}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            disabled={locked}
            // Otherwise the browser ignores the same file after it was corrected.
            onClick={(event) => {
              event.currentTarget.value = '';
              pictures.changeDraft({ file: undefined });
            }}
            onChange={(event) => pictures.changeDraft({ file: event.target.files?.[0] })}
          />
        </label>
        <label className="field">
          What the new picture shows
          <input
            type="text"
            value={draft.alt}
            readOnly={locked}
            onChange={(event) => pictures.changeDraft({ alt: event.target.value })}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return;
              // Enter would save the whole template.
              event.preventDefault();
              add();
            }}
          />
        </label>
        <p>Email programs that hide pictures show these words instead.</p>
        <PlaceField
          label="Place of the new picture"
          value={draft.position}
          disabled={locked}
          onChange={(position) => pictures.changeDraft({ position })}
        />
        {preparing && <p role="status">Preparing the picture…</p>}
        {problem && (
          <p role="alert" className="error">
            {PROBLEMS[problem]}
          </p>
        )}
        {pictures.error !== undefined && (
          <ErrorMessage
            error={pictures.error}
            unknown="This file could not be read. Choose it again."
          />
        )}
        <div className="buttons">
          <button type="button" aria-disabled={locked} onClick={add}>
            Add picture
          </button>
          {pictures.hasDraft && !locked && (
            <button type="button" onClick={pictures.dropDraft}>
              Do not add
            </button>
          )}
        </div>
      </div>
    </fieldset>
  );
}

interface PlaceProps {
  label: string;
  value: PicturePosition;
  disabled: boolean;
  onChange: (position: PicturePosition) => void;
}

function PlaceField({ label, value, disabled, onChange }: PlaceProps) {
  return (
    <label className="field">
      {label}
      <select
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value as PicturePosition)}
      >
        <option value="above">Above the text</option>
        <option value="below">Below the text</option>
      </select>
    </label>
  );
}

function Shown({ picture: { data, type, alt } }: { picture: TemplatePicture }) {
  const address = useMemo(() => pictureAddress({ data, type }), [data, type]);
  return <img className="picture" src={address} alt={alt} />;
}
