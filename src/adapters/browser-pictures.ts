import type { PictureOpener } from '../modules/templates/pictures.ts';

/** Opens and draws pictures with the browser. An image element turns a sideways photo upright. */
export const browserPictures: PictureOpener = {
  async open(bytes, type) {
    const image = new Image();
    const address = URL.createObjectURL(new Blob([bytes], { type }));
    image.src = address;
    try {
      await image.decode();
    } catch {
      return undefined;
    } finally {
      URL.revokeObjectURL(address);
    }
    return {
      width: image.naturalWidth,
      height: image.naturalHeight,
      toJpeg: (width, height, quality) => draw(image, width, height, quality),
    };
  },
};

async function draw(image: HTMLImageElement, width: number, height: number, quality: number) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) return undefined;
  // A JPEG has no transparent parts. Without this, they become black.
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, width, height);
  context.imageSmoothingQuality = 'high';
  context.drawImage(image, 0, 0, width, height);
  const jpeg = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, 'image/jpeg', quality),
  );
  return jpeg ? new Uint8Array(await jpeg.arrayBuffer()) : undefined;
}
