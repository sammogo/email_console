/**
 * Brings the pictures of a template or campaign back. A template can have 0.4 MB of them, so each
 * picture of the backup stays the text of the file until it is saved.
 */
import { fromBase64, toBase64 } from '../../shared/base64.ts';
import { isSame } from '../../shared/is-same.ts';
import { MAX_PICTURES } from '../templates/pictures.ts';
import type { FileBytes, SavedRecord } from './backup.ts';

type Fields = SavedRecord['data'];

export interface RestoredPictures {
  /** Those that are missing now or different, as they are in the file. */
  changes: (SavedRecord & { isNew: boolean })[];
  /** The paths of those that the backup does not have. */
  removed: string[];
}

/** Where the pictures of this template or campaign can be. */
export const picturePaths = (owner: string): string[] =>
  Array.from({ length: MAX_PICTURES }, (_, index) => `${owner}/pictures/${index + 1}`);

/** Compares all pictures of one template or campaign. `current` is what the database holds. */
export function picturesToRestore(saved: SavedRecord[], current: SavedRecord[]): RestoredPictures {
  const now = new Map(current.map(({ path, data }) => [path, data]));
  const inBackup = new Set(saved.map(({ path }) => path));
  return {
    changes: saved
      .filter(({ path, data }) => !isSamePicture(data, now.get(path)))
      .map((picture) => ({ ...picture, isNew: !now.has(picture.path) })),
    removed: [...now.keys()].filter((path) => !inBackup.has(path)),
  };
}

function isSamePicture(saved: Fields, current: Fields | undefined): boolean {
  const bytes = current?.['data'];
  if (!(bytes instanceof Uint8Array)) return false;
  return isSame({ ...current, data: { $bytes: toBase64(bytes) } }, saved);
}

/** The picture as the database holds it. openBackup() has checked its text. */
export const toDatabase = ({ data, ...fields }: Fields): Fields => ({
  ...fields,
  data: fromBase64((data as FileBytes).$bytes)!,
});
