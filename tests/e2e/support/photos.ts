/** Makes real pictures for tests, so that the project needs no picture files. */
import { crc32 } from 'node:zlib';
import type { Page } from '@playwright/test';

export type Kind = 'jpeg' | 'png' | 'webp';
/** `corners` are four colors, `noise` cannot be made small well, and `clear` has a see-through half. */
export type Look = 'corners' | 'noise' | 'clear';

/** The colors of `corners`, from the top left to the bottom right. */
export const CORNERS = ['red', 'green', 'blue', 'yellow'] as const;

/** Draws a picture with the browser. */
export async function draw(
  page: Page,
  kind: Kind,
  width: number,
  height: number,
  look: Look = 'corners',
): Promise<Buffer> {
  const base64 = await page.evaluate(
    async ({ kind, width, height, look }) => {
      const canvas = document.createElement('canvas');
      Object.assign(canvas, { width, height });
      const context = canvas.getContext('2d')!;
      if (look === 'noise') {
        const image = context.createImageData(width, height);
        let seed = 7;
        for (let at = 0; at < image.data.length; at += 1) {
          seed = (Math.imul(seed, 1_103_515_245) + 12_345) & 0x7fffffff;
          image.data[at] = at % 4 === 3 ? 255 : (seed >> 16) & 255;
        }
        context.putImageData(image, 0, 0);
      } else if (look === 'clear') {
        context.fillStyle = '#ff0000';
        context.fillRect(0, 0, width / 2, height);
      } else {
        ['#ff0000', '#008000', '#0000ff', '#ffff00'].forEach((color, index) => {
          context.fillStyle = color;
          const [left, top] = [(index % 2) * (width / 2), index < 2 ? 0 : height / 2];
          context.fillRect(left, top, width / 2, height / 2);
        });
      }
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, `image/${kind}`, 0.9),
      );
      const reader = new FileReader();
      await new Promise((resolve) => {
        reader.onload = resolve;
        reader.readAsDataURL(blob!);
      });
      return (reader.result as string).split(',')[1]!;
    },
    { kind, width, height, look },
  );
  return Buffer.from(base64, 'base64');
}

const uint16 = (value: number) => {
  const bytes = Buffer.alloc(2);
  bytes.writeUInt16LE(value);
  return bytes;
};
const uint32 = (value: number) => {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32LE(value);
  return bytes;
};
const entry = (tag: number, type: number, count: number, value: Buffer) =>
  Buffer.concat([uint16(tag), uint16(type), uint32(count), value, Buffer.alloc(4 - value.length)]);

/** A block of a JPEG. Its length includes the two bytes of the length itself. */
const segment = (marker: number, content: Buffer) => {
  const length = Buffer.alloc(2);
  length.writeUInt16BE(content.length + 2);
  return Buffer.concat([Buffer.from([0xff, marker]), length, content]);
};

/** A made-up place, camera and note. */
export const SECRETS = ['Made-up camera', 'Made-up place', 'Made-up note'];

/** Adds what a phone adds to a JPEG: how it was held, a made-up location, and texts. */
export function addHiddenData(jpeg: Buffer, orientation = 1): Buffer {
  const [camera, place, note] = SECRETS.map((text) => Buffer.from(`${text}\0`));
  // Positions count from the start of "II".
  const cameraAt = 8 + 2 + 3 * 12 + 4;
  const gpsAt = cameraAt + camera!.length + (camera!.length % 2);
  const placesAt = gpsAt + 2 + 4 * 12 + 4;
  const angle = (...parts: number[]) =>
    Buffer.concat(parts.flatMap((part) => [uint32(part), uint32(1)]));
  const tiff = Buffer.concat([
    Buffer.from('II*\0'),
    uint32(8),
    uint16(3),
    entry(0x010f, 2, camera!.length, uint32(cameraAt)),
    entry(0x0112, 3, 1, uint16(orientation)),
    entry(0x8825, 4, 1, uint32(gpsAt)),
    uint32(0),
    camera!,
    Buffer.alloc(camera!.length % 2),
    uint16(4),
    entry(1, 2, 2, Buffer.from('N\0')),
    entry(2, 5, 3, uint32(placesAt)),
    entry(3, 2, 2, Buffer.from('E\0')),
    entry(4, 5, 3, uint32(placesAt + 24)),
    uint32(0),
    angle(12, 34, 56),
    angle(65, 43, 21),
  ]);
  return Buffer.concat([
    jpeg.subarray(0, 2),
    segment(0xe1, Buffer.concat([Buffer.from('Exif\0\0'), tiff])),
    segment(0xe1, Buffer.concat([Buffer.from('http://ns.adobe.com/xap/1.0/\0'), place!])),
    segment(0xfe, note!),
    jpeg.subarray(2),
  ]);
}

/** The blocks of a JPEG before its picture, and the size in it. */
export function readJpeg(jpeg: Buffer) {
  // E0 only says that it is a JPEG. E1 to EF and FE can hold hidden data.
  const hidden: { marker: number; content: string }[] = [];
  let size: { width: number; height: number } | undefined;
  if (jpeg.readUInt16BE(0) !== 0xffd8) throw new Error('This is not a JPEG.');
  for (let at = 2; at < jpeg.length; at += 2 + jpeg.readUInt16BE(at + 2)) {
    const marker = jpeg[at + 1]!;
    if (jpeg[at] !== 0xff) throw new Error('This JPEG is damaged.');
    if ((marker > 0xe0 && marker <= 0xef) || marker === 0xfe) {
      const end = at + 2 + jpeg.readUInt16BE(at + 2);
      hidden.push({ marker, content: jpeg.toString('latin1', at + 4, end) });
    }
    if (marker === 0xc0 || marker === 0xc2) {
      size = { height: jpeg.readUInt16BE(at + 5), width: jpeg.readUInt16BE(at + 7) };
    }
    if (marker === 0xda) break;
  }
  return { ...size, hidden };
}

const pngBlock = (name: string, content: Buffer) => {
  const named = Buffer.concat([Buffer.from(name), content]);
  const [length, checksum] = [Buffer.alloc(4), Buffer.alloc(4)];
  length.writeUInt32BE(content.length);
  checksum.writeUInt32BE(crc32(named));
  return Buffer.concat([length, named, checksum]);
};

/** Turns a PNG into an animation of one picture. */
export function animatePng(png: Buffer): Buffer {
  const [width, height] = [png.subarray(16, 20), png.subarray(20, 24)];
  const frame = Buffer.concat([Buffer.alloc(4), width, height, Buffer.alloc(8)]);
  const time = Buffer.from([0, 1, 0, 10, 0, 0]);
  const start = 8 + 25;
  return Buffer.concat([
    png.subarray(0, start),
    pngBlock('acTL', Buffer.from([0, 0, 0, 1, 0, 0, 0, 0])),
    pngBlock('fcTL', Buffer.concat([frame, time])),
    png.subarray(start),
  ]);
}

const riffBlock = (name: string, content: Buffer) =>
  Buffer.concat([
    Buffer.from(name),
    uint32(content.length),
    content,
    Buffer.alloc(content.length % 2),
  ]);

/** Turns a simple WebP without transparent parts into an animation that shows it twice. */
export function animateWebp(webp: Buffer, width: number, height: number): Buffer {
  let at = 12;
  while (webp.toString('latin1', at, at + 4) !== 'VP8 ') {
    if (at >= webp.length) throw new Error('This WebP has no simple picture.');
    const length = webp.readUInt32LE(at + 4);
    at += 8 + length + (length % 2);
  }
  const picture = webp.subarray(at, at + 8 + webp.readUInt32LE(at + 4));
  const uint24 = (value: number) => uint32(value).subarray(0, 3);
  const size = Buffer.concat([uint24(width - 1), uint24(height - 1)]);
  const frame = riffBlock(
    'ANMF',
    Buffer.concat([Buffer.alloc(6), size, uint24(100), Buffer.alloc(1), picture]),
  );
  const content = Buffer.concat([
    Buffer.from('WEBP'),
    riffBlock('VP8X', Buffer.concat([Buffer.from([0b10, 0, 0, 0]), size])),
    riffBlock('ANIM', Buffer.alloc(6)),
    frame,
    frame,
  ]);
  return Buffer.concat([Buffer.from('RIFF'), uint32(content.length), content]);
}

/** Opens a picture with the browser. Returns its size and the colors in the middle of each corner. */
export function look(page: Page, picture: Buffer, type = 'image/jpeg') {
  return page.evaluate(
    async (address) => {
      const image = new Image();
      image.src = address;
      await image.decode();
      const { naturalWidth: width, naturalHeight: height } = image;
      const canvas = document.createElement('canvas');
      Object.assign(canvas, { width, height });
      const context = canvas.getContext('2d')!;
      context.drawImage(image, 0, 0);
      const known: Record<string, number[]> = {
        red: [255, 0, 0],
        green: [0, 128, 0],
        blue: [0, 0, 255],
        yellow: [255, 255, 0],
        white: [255, 255, 255],
        black: [0, 0, 0],
      };
      const colorAt = (left: number, top: number) => {
        const pixel = context.getImageData(left * width, top * height, 1, 1).data;
        const found = Object.entries(known).find(([, color]) =>
          color.every((value, index) => Math.abs(value - pixel[index]!) < 25),
        );
        return found ? found[0] : [...pixel].join(',');
      };
      return {
        width,
        height,
        colors: [
          colorAt(0.25, 0.25),
          colorAt(0.75, 0.25),
          colorAt(0.25, 0.75),
          colorAt(0.75, 0.75),
        ],
      };
    },
    `data:${type};base64,${picture.toString('base64')}`,
  );
}
