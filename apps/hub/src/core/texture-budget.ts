import type { CompressedTexture, Material, Mesh, Object3D, Source, Texture } from 'three';

/**
 * Shrinks a model's textures as it loads, before they reach the graphics chip. It works on whatever
 * file arrives and saves graphics memory, not download.
 */

/** The size to shrink to, keeping the shape. Null when the image already fits. */
export function fitSize(width: number, height: number, max: number): { width: number; height: number } | null {
  const longest = Math.max(width, height);
  if (!(longest > max)) return null;
  const scale = max / longest;
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

type Pixels = ImageBitmap | HTMLImageElement | HTMLCanvasElement;

function isPixels(data: unknown): data is Pixels {
  return (typeof ImageBitmap !== 'undefined' && data instanceof ImageBitmap)
    || (typeof HTMLImageElement !== 'undefined' && data instanceof HTMLImageElement);
}

/**
 * Colour conversion stays off, so normal and data maps keep their numbers. An ImageBitmap is
 * uploaded as it is, ignoring flipY and premultiplyAlpha, so it is resized to another ImageBitmap
 * in the same state. An image element honours both at upload, and so does the canvas that replaces it.
 */
async function resized(data: Pixels, size: { width: number; height: number }, premultiplied: boolean): Promise<Pixels> {
  if (typeof ImageBitmap !== 'undefined' && data instanceof ImageBitmap) {
    return createImageBitmap(data, {
      resizeWidth: size.width, resizeHeight: size.height, resizeQuality: 'high',
      premultiplyAlpha: premultiplied ? 'premultiply' : 'none', colorSpaceConversion: 'none',
    });
  }
  const canvas = document.createElement('canvas');
  canvas.width = size.width;
  canvas.height = size.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2d context unavailable');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(data, 0, 0, size.width, size.height);
  return canvas;
}

async function shrink(source: Source<unknown>, max: number, premultiplied: boolean): Promise<void> {
  const data: unknown = source.data;
  if (!isPixels(data)) return;
  const size = fitSize(data.width, data.height, max);
  if (!size) return;
  try {
    source.data = await resized(data, size, premultiplied);
    if (data instanceof ImageBitmap) data.close();
  } catch (error) {
    console.warn('[graphics] texture kept at full size', error);
  }
}

/**
 * Compressed textures cannot be resized here, but their smaller mip levels are already in the file.
 * Some formats only start at a level whose sides are multiples of four.
 */
function dropTopLevels(texture: CompressedTexture, max: number): void {
  const levels = texture.mipmaps;
  if (!levels) return;
  if (!levels.length || !fitSize(levels[0]!.width, levels[0]!.height, max)) return;
  const top = levels.findIndex(({ width, height }) => !fitSize(width, height, max) && width % 4 === 0 && height % 4 === 0);
  if (top < 1) return;
  const { width, height } = levels[top]!;
  texture.mipmaps = levels.slice(top);
  texture.image = { width, height };
}

function texturesOf(root: Object3D): Set<Texture> {
  const textures = new Set<Texture>();
  root.traverse((obj) => {
    const { material } = obj as Mesh;
    if (!material) return;
    for (const mat of Array.isArray(material) ? material : [material]) {
      for (const value of Object.values(mat as Material)) if ((value as Texture | null)?.isTexture) textures.add(value as Texture);
    }
  });
  return textures;
}

/**
 * Bring a freshly loaded model's textures down to `max` on the longest side. Call it before the
 * model is drawn: sizes are fixed at the first upload. Textures that share an image are done once.
 */
export async function limitTextures(root: Object3D, max: number): Promise<void> {
  if (!Number.isFinite(max)) return;
  const sources = new Map<Source<unknown>, boolean>();
  for (const texture of texturesOf(root)) {
    if ((texture as CompressedTexture).isCompressedTexture) dropTopLevels(texture as CompressedTexture, max);
    else sources.set(texture.source, texture.premultiplyAlpha);
  }
  await Promise.all([...sources].map(([source, premultiplied]) => shrink(source, max, premultiplied)));
}
