import type {
  OpenedPicture,
  PictureOpener,
  PictureType,
} from '../../modules/templates/pictures.ts';

/** Imitates the drawing of the browser. Every picture has the size that is set here. */
export class FakePictures implements PictureOpener {
  width = 4000;
  height = 3000;
  /** False imitates a damaged picture. */
  canOpen = true;
  /** The size of a drawn picture, or nothing when the browser cannot draw it. */
  bytesOf: (width: number, height: number, quality: number) => number | undefined = () => 1000;
  /** Set this to a promise to imitate a slow phone. */
  waitFor: Promise<void> = Promise.resolve();
  readonly opened: PictureType[] = [];
  readonly drawn: { width: number; height: number; quality: number }[] = [];

  /** A drawn picture is filled with the last byte of the file, so that tests can tell them apart. */
  async open(bytes: Uint8Array, type: PictureType): Promise<OpenedPicture | undefined> {
    this.opened.push(type);
    await this.waitFor;
    if (!this.canOpen) return undefined;
    return {
      width: this.width,
      height: this.height,
      toJpeg: (width, height, quality) => {
        this.drawn.push({ width, height, quality });
        const size = this.bytesOf(width, height, quality);
        return Promise.resolve(
          size === undefined ? undefined : new Uint8Array(size).fill(bytes.at(-1)!),
        );
      },
    };
  }
}
