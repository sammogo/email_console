/** Writes bytes as base64 text. */
export const toBase64 = (bytes: Uint8Array): string =>
  btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''));

/** The opposite. Returns nothing unless the text is exactly what toBase64() writes. */
export function fromBase64(text: string): Uint8Array | undefined {
  let letters: string;
  try {
    letters = atob(text);
  } catch {
    return undefined;
  }
  const bytes = Uint8Array.from(letters, (letter) => letter.charCodeAt(0));
  // atob() also accepts spaces and missing or useless characters at the end.
  return toBase64(bytes) === text ? bytes : undefined;
}
