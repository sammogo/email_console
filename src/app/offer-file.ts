/** Saves a text file on this device. It is sent nowhere. */

/** A phone can ask first where to save the file, so its content stays a little longer. */
const KEEP_FOR = 60_000;

export interface OfferedFile {
  /** For a link that saves it again. */
  address: string;
  /** Call this when the link is gone, so that the memory becomes free. */
  forget: () => void;
}

/** Starts the download. `parts` are the pieces of the text, one after the other. */
export function offerFile(name: string, parts: string[]): OfferedFile {
  const address = URL.createObjectURL(new Blob(parts, { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = address;
  link.download = name;
  link.click();
  return {
    address,
    forget: () => void setTimeout(() => URL.revokeObjectURL(address), KEEP_FOR),
  };
}
