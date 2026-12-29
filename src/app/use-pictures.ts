import { useState } from 'react';
import {
  preparePicture,
  type NewPicture,
  type PictureOpener,
  type PictureRefusal,
  type TemplatePicture,
} from '../modules/templates/pictures.ts';
import { useAction } from './use-action.ts';

export interface Pictures {
  /** The pictures that will be saved. */
  list: TemplatePicture[];
  change: (index: number, change: Partial<Pick<TemplatePicture, 'alt' | 'position'>>) => void;
  remove: (index: number) => void;
  /** What she is about to add. */
  draft: NewPicture;
  hasDraft: boolean;
  changeDraft: (change: Partial<NewPicture>) => void;
  dropDraft: () => void;
  /** It changes when the file field must become empty. */
  turn: number;
  add: () => Promise<void>;
  /** True while a picture is made small. */
  preparing: boolean;
  /** `not-added` means that she wanted to save while a picture was not added yet. */
  problem: PictureRefusal | 'not-added' | undefined;
  /** A file that could not be read. */
  error: unknown;
  isChanged: boolean;
  /** Checks that no picture is waiting to be added, and says so when one is. */
  isReadyToSave: () => boolean;
}

const NO_DRAFT: NewPicture = { file: undefined, alt: '', position: 'above' };

/** Holds the pictures of the editor until they are saved together with the text. */
export function usePictures(opener: PictureOpener, start: TemplatePicture[]): Pictures {
  const [list, setList] = useState(start);
  const [draft, setDraft] = useState(NO_DRAFT);
  const [turn, setTurn] = useState(0);
  const [problem, setProblem] = useState<Pictures['problem']>();
  const hasDraft = draft.file !== undefined || draft.alt.trim() !== '';

  const dropDraft = () => {
    setDraft(NO_DRAFT);
    setTurn(turn + 1);
    setProblem(undefined);
    forgetError();
  };
  const {
    run: add,
    busy: preparing,
    error,
    forgetError,
  } = useAction(async () => {
    setProblem(undefined);
    const result = await preparePicture(opener, draft, list.length);
    if (result.status === 'refused') return setProblem(result.reason);
    // She may have changed the other pictures meanwhile.
    setList((current) => [...current, result.picture]);
    dropDraft();
  });

  return {
    list,
    change: (index, change) =>
      setList(list.map((picture, at) => (at === index ? { ...picture, ...change } : picture))),
    remove: (index) => setList(list.filter((_, at) => at !== index)),
    draft,
    hasDraft,
    changeDraft: (change) => {
      setDraft({ ...draft, ...change });
      setProblem(undefined);
      forgetError();
    },
    dropDraft,
    turn,
    add,
    preparing,
    problem,
    error,
    isChanged: hasDraft || !areSame(list, start),
    isReadyToSave: () => {
      if (preparing) return false;
      if (hasDraft) setProblem('not-added');
      return !hasDraft;
    },
  };
}

const areSame = (some: TemplatePicture[], others: TemplatePicture[]) =>
  some.length === others.length &&
  some.every(({ data, alt, position }, index) => {
    const other = others[index]!;
    // The content of a picture never changes, so comparing every byte is not necessary.
    return data === other.data && alt === other.alt && position === other.position;
  });
