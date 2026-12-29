import { describe, expect, it, vi } from 'vitest';
import { FakePictures } from '../../adapters/fakes/fake-pictures.ts';
import { cleanDescription, descriptionProblem, preparePicture } from './pictures.ts';

const MEGABYTE = 1024 * 1024;
const LIMIT = 100 * 1024;

/** Text stands for its bytes, so "\xff" is the byte 255. */
const bytes = (text: string) => Uint8Array.from(text, (letter) => letter.charCodeAt(0));
const file = (text: string) => new Blob([bytes(text)]);
const JPEG = '\xff\xd8\xff\xe0 photo';
const PNG = '\x89PNG\r\n\x1a\n';
const block = (name: string, content = '') =>
  `\0\0\0${String.fromCharCode(content.length)}${name}${content}\0\0\0\0`;
const HEADER = block('IHDR', 'thirteen byte');
const webp = (content: string) => `RIFF\x20\0\0\0WEBP${content}`;

const prepare = (pictures: FakePictures, text: string, alt = 'A rose', count = 0) =>
  preparePicture(pictures, { file: file(text), alt, position: 'below' }, count);
const refused = (reason: string) => ({ status: 'refused', reason });

describe('EC-040 AC-3: the kind of file', () => {
  it.each([
    ['an SVG', '<svg xmlns="http://www.w3.org/2000/svg"/>', 'wrong-kind'],
    ['a PDF', '%PDF-1.7', 'wrong-kind'],
    ['a text', 'Hello', 'wrong-kind'],
    ['an empty file', '', 'wrong-kind'],
    ['a sound in a RIFF file', 'RIFF\x20\0\0\0WAVEfmt ', 'wrong-kind'],
    ['a video', '\0\0\0\x18ftypisom', 'wrong-kind'],
    ['a text that names a kind later', `Hello ${JPEG} ${PNG} GIF89a`, 'wrong-kind'],
    ['a GIF', 'GIF89a', 'animated'],
    ['an old GIF', 'GIF87a', 'animated'],
    ['an animated PNG', PNG + HEADER + block('acTL', '12345678') + block('IDAT'), 'animated'],
    ['an animated WebP', webp('VP8X\x0a\0\0\0\x12'), 'animated'],
    ['a HEIC photo', '\0\0\0\x18ftypheic', 'cannot-open'],
    ['another HEIC photo', '\0\0\0\x18ftypmif1', 'cannot-open'],
    ['a HEIC film', '\0\0\0\x18ftyphevc', 'cannot-open'],
    ['an AVIF picture', '\0\0\0\x18ftypavif', 'cannot-open'],
  ])('refuses %s, and does not open it', async (_name, text, reason) => {
    const pictures = new FakePictures();
    expect(await prepare(pictures, text)).toEqual(refused(reason));
    expect(pictures.opened).toEqual([]);
  });

  it.each([
    ['a JPEG', JPEG, 'image/jpeg'],
    ['a PNG', PNG + HEADER + block('IDAT'), 'image/png'],
    // Only the name of a block counts, and an announcement comes before the picture.
    ['a PNG with other words', PNG + block('tEXt', 'acTL') + block('IDAT', 'acTL'), 'image/png'],
    ['a PNG with a late announcement', PNG + block('IDAT') + block('acTL'), 'image/png'],
    ['a PNG that ends early', PNG + HEADER, 'image/png'],
    ['a simple WebP', webp('VP8 \x0a\0\0\0\x12'), 'image/webp'],
    ['an extended WebP that does not move', webp('VP8X\x0a\0\0\0\x10'), 'image/webp'],
  ])('accepts %s', async (_name, text, type) => {
    const pictures = new FakePictures();
    expect((await prepare(pictures, text)).status).toBe('ready');
    expect(pictures.opened).toEqual([type]);
  });

  it('refuses a picture that the browser cannot open', async () => {
    const pictures = new FakePictures();
    pictures.canOpen = false;
    expect(await prepare(pictures, JPEG)).toEqual(refused('cannot-open'));
  });
});

describe('EC-040 AC-4: what a new picture needs', () => {
  it.each(['', '  \n '])('refuses the description "%s"', async (alt) => {
    expect(await prepare(new FakePictures(), JPEG, alt)).toEqual(refused('no-description'));
  });

  it('allows a description of up to 200 characters', async () => {
    const pictures = new FakePictures();
    expect(await prepare(pictures, JPEG, ` ${'a'.repeat(200)} `)).toMatchObject({
      status: 'ready',
      picture: { alt: 'a'.repeat(200) },
    });
    expect(await prepare(pictures, JPEG, 'a'.repeat(201))).toEqual(refused('long-description'));
    expect(descriptionProblem('a'.repeat(200))).toBeUndefined();
  });

  it('makes one line of a description', () => {
    expect(cleanDescription(' A red\r\nrose\u2028in \v a \u0001vase\u0085 ')).toBe(
      'A red rose in a vase',
    );
    expect(descriptionProblem('\u0001')).toBe('no-description');
  });

  it.each([
    '{{firstName}}',
    'For {{ LASTNAME }}',
    '{{nickname}}',
    '{{firstName',
    '{{',
    '{{first\nName}}',
  ])('EC-041: refuses the field in the description %j', async (alt) => {
    expect(await prepare(new FakePictures(), JPEG, alt)).toEqual(refused('field-in-description'));
  });

  it('EC-041: allows other brackets in a description', () => {
    expect(descriptionProblem('A {red} rose [new] }}')).toBeUndefined();
  });

  it('allows a third picture and refuses a fourth', async () => {
    expect((await prepare(new FakePictures(), JPEG, 'A rose', 2)).status).toBe('ready');
    expect(await prepare(new FakePictures(), JPEG, 'A rose', 3)).toEqual(refused('too-many'));
  });

  it('asks for a file', async () => {
    const wanted = { file: undefined, alt: 'A rose', position: 'above' } as const;
    expect(await preparePicture(new FakePictures(), wanted, 0)).toEqual(refused('no-file'));
  });

  it('refuses a file over 15 MB without reading it, and reads one of 15 MB', async () => {
    const arrayBuffer = vi.fn(() => Promise.resolve(bytes(JPEG).buffer));
    const prepareSize = (size: number) =>
      preparePicture(
        new FakePictures(),
        { file: { size, arrayBuffer }, alt: 'A rose', position: 'above' },
        0,
      );
    expect(await prepareSize(15 * MEGABYTE + 1)).toEqual(refused('too-large'));
    expect(arrayBuffer).not.toHaveBeenCalled();
    expect((await prepareSize(15 * MEGABYTE)).status).toBe('ready');
  });
});

describe('EC-040 AC-2: choosing size and quality', () => {
  const sizes = ({ drawn }: FakePictures) =>
    drawn.map(({ width, height, quality }) => [width, height, quality]);

  it('makes a large photo 1,000 pixels wide, in the best quality that fits', async () => {
    const pictures = new FakePictures();
    pictures.bytesOf = (_width, _height, quality) => (quality > 0.7 ? LIMIT + 1 : LIMIT);
    expect(await prepare(pictures, `${JPEG}\x07`)).toEqual({
      status: 'ready',
      picture: {
        data: new Uint8Array(LIMIT).fill(7),
        type: 'image/jpeg',
        width: 1000,
        height: 750,
        alt: 'A rose',
        position: 'below',
      },
    });
    expect(sizes(pictures)).toEqual([
      [1000, 750, 0.85],
      [1000, 750, 0.75],
      [1000, 750, 0.65],
    ]);
  });

  it('lowers the width only after the quality', async () => {
    const pictures = new FakePictures();
    pictures.bytesOf = (width) => (width > 700 ? LIMIT + 1 : 5);
    expect(await prepare(pictures, JPEG)).toMatchObject({ picture: { width: 640, height: 480 } });
    expect(sizes(pictures)).toEqual([
      ...[0.85, 0.75, 0.65, 0.55].map((quality) => [1000, 750, quality]),
      ...[0.85, 0.75, 0.65, 0.55].map((quality) => [800, 600, quality]),
      [640, 480, 0.85],
    ]);
  });

  it.each([
    [1, 1, 1, 1],
    [30, 20, 30, 20],
    [1000, 10, 1000, 10],
    [1001, 1001, 1000, 1000],
    // A very wide line still has one row.
    [9000, 2, 1000, 1],
  ])('makes %i by %i pixels %i by %i, and enlarges nothing', async (width, height, ...expected) => {
    const pictures = Object.assign(new FakePictures(), { width, height });
    expect((await prepare(pictures, JPEG)).status).toBe('ready');
    expect(sizes(pictures)).toEqual([[...expected, 0.85]]);
  });

  it('makes a picture smaller when the browser cannot draw it so large', async () => {
    const pictures = Object.assign(new FakePictures(), { width: 1000, height: 20_000 });
    pictures.bytesOf = (_width, height) => (height > 16_384 ? undefined : 5);
    expect(await prepare(pictures, JPEG)).toMatchObject({
      picture: { width: 800, height: 16_000 },
    });
  });

  it('gives up when no size fits', async () => {
    const pictures = new FakePictures();
    pictures.bytesOf = () => undefined;
    expect(await prepare(pictures, JPEG)).toEqual(refused('cannot-open'));
    expect(pictures.drawn.at(-1)).toEqual({ width: 1, height: 1, quality: 0.55 });
  });
});
