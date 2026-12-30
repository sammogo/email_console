import { hasField } from './name-fields.ts';

/** Above or below the text of the email. */
export type PicturePosition = 'above' | 'below';

export interface TemplatePicture {
  data: Uint8Array;
  type: 'image/jpeg';
  width: number;
  height: number;
  /** What the picture shows, for everyone who cannot see it. */
  alt: string;
  position: PicturePosition;
}

/** A picture that the browser could open, standing upright. */
export interface OpenedPicture {
  width: number;
  height: number;
  /**
   * Draws it on white in this size, without any hidden data. The quality goes from 0 to 1. Returns
   * nothing when the browser cannot draw this size.
   */
  toJpeg(width: number, height: number, quality: number): Promise<Uint8Array | undefined>;
}

export interface PictureOpener {
  /** Returns nothing when the browser cannot open the picture. */
  open(bytes: Uint8Array<ArrayBuffer>, type: PictureType): Promise<OpenedPicture | undefined>;
}

/** What the owner chose for a new picture. */
export interface NewPicture {
  file: Pick<Blob, 'size' | 'arrayBuffer'> | undefined;
  alt: string;
  position: PicturePosition;
}

export type PictureType = 'image/jpeg' | 'image/png' | 'image/webp';
export type DescriptionProblem = 'no-description' | 'long-description' | 'field-in-description';
export type PictureRefusal =
  | DescriptionProblem
  | 'too-many'
  | 'no-file'
  | 'too-large'
  | 'wrong-kind'
  | 'animated'
  | 'cannot-open';
export type PreparedPicture =
  { status: 'ready'; picture: TemplatePicture } | { status: 'refused'; reason: PictureRefusal };

/** The database rules have the same limits, except for the size of the chosen file. */
export const MAX_PICTURES = 3;
export const MAX_DESCRIPTION = 200;
export const MAX_FILE_MEGABYTES = 15;
export const MAX_WIDTH = 1000;
export const MAX_BYTES = 100 * 1024;

/** Below this quality, a smaller picture looks better than a worse one. */
const QUALITIES = [0.85, 0.75, 0.65, 0.55];
const NEXT_WIDTH = 0.8;

/** Makes one line, without invisible control characters. */
export const cleanDescription = (alt: string): string => alt.replace(/[\s\p{Cc}]+/gu, ' ').trim();

export function descriptionProblem(alt: string): DescriptionProblem | undefined {
  const cleaned = cleanDescription(alt);
  if (!cleaned) return 'no-description';
  if (cleaned.length > MAX_DESCRIPTION) return 'long-description';
  // Nothing fills in a description, so a customer would see the braces.
  return hasField(cleaned) ? 'field-in-description' : undefined;
}

/** Checks a chosen file and makes it small. `count` is how many pictures the template has. */
export async function preparePicture(
  opener: PictureOpener,
  { file, alt, position }: NewPicture,
  count: number,
): Promise<PreparedPicture> {
  const refuse = (reason: PictureRefusal): PreparedPicture => ({ status: 'refused', reason });
  if (count >= MAX_PICTURES) return refuse('too-many');
  if (!file) return refuse('no-file');
  if (file.size > MAX_FILE_MEGABYTES * 1024 * 1024) return refuse('too-large');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const kind = kindOf(bytes);
  if (kind === 'wrong-kind' || kind === 'animated' || kind === 'cannot-open') return refuse(kind);
  const problem = descriptionProblem(alt);
  if (problem) return refuse(problem);
  const opened = await opener.open(bytes, kind);
  const small = opened && (await shrink(opened));
  if (!small) return refuse('cannot-open');
  const picture = { ...small, type: 'image/jpeg' as const, alt: cleanDescription(alt), position };
  return { status: 'ready', picture };
}

const letters = (bytes: Uint8Array, start: number, end: number) =>
  String.fromCharCode(...bytes.subarray(start, end));

/** Looks at the content, because a file can have any name. */
function kindOf(bytes: Uint8Array): PictureType | 'wrong-kind' | 'animated' | 'cannot-open' {
  const start = letters(bytes, 0, 12);
  if (start.startsWith('\xff\xd8\xff')) return 'image/jpeg';
  if (start.startsWith('\x89PNG\r\n\x1a\n')) return isAnimatedPng(bytes) ? 'animated' : 'image/png';
  if (/^RIFF[^]{4}WEBP$/.test(start)) return isAnimatedWebp(bytes) ? 'animated' : 'image/webp';
  if (/^GIF8[79]a/.test(start)) return 'animated';
  // HEIC and AVIF, which many phones use. Most browsers cannot open HEIC.
  if (/^[^]{4}ftyp(hei|hev|mif1|avif)/.test(start)) return 'cannot-open';
  return 'wrong-kind';
}

/** Whether the app could have saved these bytes, which are always a small JPEG. */
export const isSmallJpeg = (bytes: Uint8Array): boolean =>
  bytes.length <= MAX_BYTES && kindOf(bytes) === 'image/jpeg';

/** A PNG is a row of blocks: length, name, content and checksum. "acTL" announces an animation. */
function isAnimatedPng(bytes: Uint8Array): boolean {
  const view = new DataView(bytes.buffer);
  for (let block = 8; block + 8 <= bytes.length; block += 12 + view.getUint32(block)) {
    const name = letters(bytes, block + 4, block + 8);
    if (name === 'acTL') return true;
    // The first picture starts here, so an announcement would have come before.
    if (name === 'IDAT') return false;
  }
  return false;
}

/** Only the extended format can move. Its first byte of settings has a bit for that. */
const isAnimatedWebp = (bytes: Uint8Array): boolean =>
  letters(bytes, 12, 16) === 'VP8X' && (bytes[20]! & 0b10) !== 0;

/** Lowers the quality, then the width, until the picture fits. It never enlarges a picture. */
async function shrink(opened: OpenedPicture) {
  let width = Math.min(MAX_WIDTH, opened.width);
  while (width >= 1) {
    const height = Math.max(1, Math.round((opened.height * width) / opened.width));
    for (const quality of QUALITIES) {
      const data = await opened.toJpeg(width, height, quality);
      if (data && data.length <= MAX_BYTES) return { data, width, height };
    }
    width = Math.floor(width * NEXT_WIDTH);
  }
  return undefined;
}
