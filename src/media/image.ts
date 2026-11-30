import type { ImageFormat } from './types';

/** Safari บน iPad จำกัดขนาดพื้นที่วาดภาพไว้ประมาณ 16.7 ล้านพิกเซล */
export const MAX_CANVAS_PIXELS = 16_777_216;

export async function decodeImage(file: Blob): Promise<ImageBitmap> {
  try {
    return await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    // เบราว์เซอร์ที่ไม่รองรับ HEIC (เช่น Chrome บนคอม) ใช้ตัวแปลงสำรอง
    const name = (file as File).name?.toLowerCase() ?? '';
    if (name.endsWith('.heic') || name.endsWith('.heif') || file.type.includes('heic') || file.type.includes('heif')) {
      const { default: heic2any } = await import('heic2any');
      const out = await heic2any({ blob: file, toType: 'image/png' });
      const blob = Array.isArray(out) ? out[0] : out;
      return await createImageBitmap(blob);
    }
    // ลองผ่าน <img> (เช่น SVG)
    return await new Promise<ImageBitmap>((resolve, reject) => {
      const img = new Image();
      const url = URL.createObjectURL(file);
      img.onload = async () => {
        try {
          const w = img.naturalWidth || 1024;
          const h = img.naturalHeight || 1024;
          const c = document.createElement('canvas');
          c.width = w;
          c.height = h;
          c.getContext('2d')!.drawImage(img, 0, 0, w, h);
          resolve(await createImageBitmap(c));
        } catch (e) {
          reject(e);
        } finally {
          URL.revokeObjectURL(url);
        }
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('decode'));
      };
      img.src = url;
    });
  }
}

/** คำนวณขนาดผลลัพธ์ ไม่ขยายภาพ และไม่เกินขีดจำกัดของ Safari */
export function fitSize(w: number, h: number, maxSide: number) {
  let scale = 1;
  if (maxSide > 0 && Math.max(w, h) > maxSide) scale = maxSide / Math.max(w, h);
  let limited = false;
  if (w * scale * h * scale > MAX_CANVAS_PIXELS) {
    scale = Math.sqrt(MAX_CANVAS_PIXELS / (w * h)) * 0.999;
    limited = true;
  }
  return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)), limited };
}

const MIME: Record<ImageFormat, string> = {
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  bmp: 'image/bmp',
};

export function imageMime(f: ImageFormat) {
  return MIME[f];
}

export async function encodeImage(
  file: File,
  target: ImageFormat,
  quality: number,
  width: number,
  height: number,
): Promise<Blob> {
  const bmp = await decodeImage(file);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bmp, 0, 0, width, height);
  bmp.close?.();
  try {
    return await encodeCanvas(canvas, target, quality);
  } finally {
    canvas.width = canvas.height = 0; // คืนหน่วยความจำให้ iPad ทันที
  }
}

/** แปลงผืนภาพเป็นไฟล์รูป (JPG/BMP จะเติมพื้นขาวแทนส่วนโปร่งใส) */
export async function encodeCanvas(src: HTMLCanvasElement, target: ImageFormat, quality: number): Promise<Blob> {
  let canvas = src;
  if (target === 'jpg' || target === 'bmp') {
    canvas = document.createElement('canvas');
    canvas.width = src.width;
    canvas.height = src.height;
    const c2 = canvas.getContext('2d')!;
    c2.fillStyle = '#ffffff';
    c2.fillRect(0, 0, canvas.width, canvas.height);
    c2.drawImage(src, 0, 0);
  }
  const width = canvas.width;
  const height = canvas.height;
  try {
    const ctx = canvas.getContext('2d', { willReadFrequently: target === 'gif' || target === 'bmp' })!;
    if (target === 'gif') return await encodeGifStill(ctx, width, height);
    if (target === 'bmp') return encodeBmp(ctx.getImageData(0, 0, width, height));
    const blob = await toBlob(canvas, MIME[target], target === 'png' ? undefined : quality);
    if (blob && blob.type === MIME[target]) return blob;
    if (target === 'webp') {
      // Safari บางรุ่นสร้าง WEBP เองไม่ได้ ใช้ตัวเข้ารหัสสำรอง
      const { default: encode } = await import('@jsquash/webp/encode');
      const buf = await encode(ctx.getImageData(0, 0, width, height), { quality: Math.round(quality * 100) });
      return new Blob([buf], { type: 'image/webp' });
    }
    if (blob) return blob;
    throw new Error('encode');
  } finally {
    if (canvas !== src) canvas.width = canvas.height = 0;
  }
}

function toBlob(c: HTMLCanvasElement, type: string, q?: number) {
  return new Promise<Blob | null>((res) => c.toBlob(res, type, q));
}

async function encodeGifStill(ctx: CanvasRenderingContext2D, w: number, h: number) {
  const { GIFEncoder, quantize, applyPalette } = await import('gifenc');
  const data = ctx.getImageData(0, 0, w, h).data;
  const palette = quantize(data, 256, { format: 'rgba4444', oneBitAlpha: true });
  const index = applyPalette(data, palette, 'rgba4444');
  const gif = GIFEncoder();
  const transparentIndex = palette.findIndex((p) => p[3] === 0);
  gif.writeFrame(index, w, h, { palette, transparent: transparentIndex >= 0, transparentIndex: Math.max(0, transparentIndex) });
  gif.finish();
  return new Blob([gif.bytes()], { type: 'image/gif' });
}

function encodeBmp(img: ImageData): Blob {
  const { width: w, height: h, data } = img;
  const rowSize = Math.ceil((w * 3) / 4) * 4;
  const size = 54 + rowSize * h;
  const buf = new ArrayBuffer(size);
  const v = new DataView(buf);
  v.setUint8(0, 0x42);
  v.setUint8(1, 0x4d);
  v.setUint32(2, size, true);
  v.setUint32(10, 54, true);
  v.setUint32(14, 40, true);
  v.setInt32(18, w, true);
  v.setInt32(22, h, true);
  v.setUint16(26, 1, true);
  v.setUint16(28, 24, true);
  v.setUint32(34, rowSize * h, true);
  v.setInt32(38, 2835, true);
  v.setInt32(42, 2835, true);
  const out = new Uint8Array(buf);
  for (let y = 0; y < h; y++) {
    const row = 54 + (h - 1 - y) * rowSize;
    for (let x = 0; x < w; x++) {
      const s = (y * w + x) * 4;
      const d = row + x * 3;
      out[d] = data[s + 2];
      out[d + 1] = data[s + 1];
      out[d + 2] = data[s];
    }
  }
  return new Blob([buf], { type: 'image/bmp' });
}

/** ประมาณขนาดไฟล์รูป (ไบต์) เพื่อแสดงให้ผู้ใช้ดูก่อนกดเริ่ม */
export function estimateImageBytes(target: ImageFormat, w: number, h: number, quality: number) {
  const px = w * h;
  switch (target) {
    case 'jpg':
      return px * (0.06 + 0.5 * quality ** 3);
    case 'webp':
      return px * (0.04 + 0.33 * quality ** 3);
    case 'png':
      return px * 1.6;
    case 'gif':
      return px * 0.7;
    case 'bmp':
      return 54 + Math.ceil((w * 3) / 4) * 4 * h;
  }
}
