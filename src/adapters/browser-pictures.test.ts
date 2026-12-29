// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { browserPictures } from './browser-pictures.ts';

// jsdom cannot open or draw pictures, so the functions of the browser are imitated here. The browser
// tests use real pictures.
const steps: unknown[][] = [];
const decode = vi.fn<() => Promise<void>>();
const files: Blob[] = [];

beforeEach(() => {
  steps.length = 0;
  files.length = 0;
  decode.mockReset().mockResolvedValue();
  Object.assign(HTMLImageElement.prototype, { decode });
  vi.stubGlobal(
    'URL',
    Object.assign(URL, {
      createObjectURL: (file: Blob) => {
        files.push(file);
        return 'blob:photo';
      },
      revokeObjectURL: (address: string) => steps.push(['forget', address]),
    }),
  );
  vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(3000);
  vi.spyOn(HTMLImageElement.prototype, 'naturalHeight', 'get').mockReturnValue(4000);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    set fillStyle(color: string) {
      steps.push(['color', color]);
    },
    fillRect: (...area: number[]) => steps.push(['fill', ...area]),
    drawImage: ({ src }: HTMLImageElement, ...area: number[]) => steps.push(['draw', src, ...area]),
  } as never);
});
afterEach(() => vi.unstubAllGlobals());

const bytes = new Uint8Array([1, 2, 3]);
const open = () => browserPictures.open(bytes, 'image/png');
/** What the browser makes of a drawing. */
const answer = (jpeg: Blob | null) =>
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (
    this: HTMLCanvasElement,
    done,
    ...settings
  ) {
    steps.push(['save', this.width, this.height, ...settings]);
    done(jpeg);
  });

describe('EC-040 AC-2: opening and drawing', () => {
  it('opens a picture as what it really is, with its upright size', async () => {
    expect(await open()).toMatchObject({ width: 3000, height: 4000 });
    expect(files.map(({ size, type }) => [size, type])).toEqual([[3, 'image/png']]);
    expect(steps).toEqual([['forget', 'blob:photo']]);
  });

  it('returns nothing for a picture that the browser cannot open', async () => {
    decode.mockRejectedValue(new DOMException('Not a picture.', 'EncodingError'));
    expect(await open()).toBeUndefined();
    expect(steps).toEqual([['forget', 'blob:photo']]);
  });

  it('draws on white, and saves as JPEG with the wanted size and quality', async () => {
    const jpeg = { arrayBuffer: () => Promise.resolve(new Uint8Array([7, 8]).buffer) } as Blob;
    answer(jpeg);
    const opened = await open();
    steps.length = 0;
    expect(await opened!.toJpeg(600, 800, 0.75)).toEqual(new Uint8Array([7, 8]));
    expect(steps).toEqual([
      ['color', '#ffffff'],
      ['fill', 0, 0, 600, 800],
      ['draw', 'blob:photo', 0, 0, 600, 800],
      ['save', 600, 800, 'image/jpeg', 0.75],
    ]);
  });

  it('returns nothing when the browser cannot draw this size', async () => {
    answer(null);
    const opened = await open();
    expect(await opened!.toJpeg(600, 80_000, 0.75)).toBeUndefined();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    expect(await opened!.toJpeg(600, 800, 0.75)).toBeUndefined();
  });
});
