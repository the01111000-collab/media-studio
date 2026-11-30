/**
 * ขั้นตอนแต่งรูป (ไม่แก้รูปต้นฉบับ): หมุน/กลับด้าน → ครอป → ปรับแสงสี/ฟิลเตอร์ → ข้อความและรูปซ้อน
 */
import { FONT } from '../video/render';
import { MAX_CANVAS_PIXELS } from '../../media/image';

export type Adjust = {
  exposure: number;
  brightness: number;
  contrast: number;
  highlights: number;
  shadows: number;
  saturation: number;
  warmth: number;
  tint: number;
  fade: number;
  sharpen: number;
  vignette: number;
};

export const ADJUST_KEYS: (keyof Adjust)[] = ['exposure', 'brightness', 'contrast', 'highlights', 'shadows', 'saturation', 'warmth', 'tint', 'fade', 'sharpen', 'vignette'];

export const ZERO_ADJUST: Adjust = { exposure: 0, brightness: 0, contrast: 0, highlights: 0, shadows: 0, saturation: 0, warmth: 0, tint: 0, fade: 0, sharpen: 0, vignette: 0 };

export type FilterId = 'none' | 'vivid' | 'warm' | 'cool' | 'fresh' | 'soft' | 'film' | 'vintage' | 'dramatic' | 'mono' | 'sepia';

export const FILTERS: Record<FilterId, { adjust: Partial<Adjust>; tone?: 'sepia' }> = {
  none: { adjust: {} },
  vivid: { adjust: { saturation: 35, contrast: 15, shadows: 8 } },
  warm: { adjust: { warmth: 40, saturation: 10, brightness: 4 } },
  cool: { adjust: { warmth: -40, tint: -5, contrast: 5 } },
  fresh: { adjust: { saturation: 20, warmth: -12, brightness: 8, highlights: -10 } },
  soft: { adjust: { contrast: -22, brightness: 10, highlights: -20, fade: 10 } },
  film: { adjust: { contrast: 18, fade: 18, saturation: -12, warmth: 10, vignette: 15 } },
  vintage: { adjust: { fade: 35, warmth: 28, saturation: -28, contrast: -10, vignette: 30 } },
  dramatic: { adjust: { contrast: 45, saturation: -30, shadows: -15, vignette: 40 } },
  mono: { adjust: { saturation: -100, contrast: 12 } },
  sepia: { adjust: { saturation: -100, contrast: 5, fade: 10 }, tone: 'sepia' },
};

export type Rect = { x: number; y: number; w: number; h: number };

export type Layer = {
  id: string;
  kind: 'text' | 'image';
  /** ตำแหน่งกึ่งกลาง 0..1 ของภาพผลลัพธ์ */
  x: number;
  y: number;
  /** ข้อความ: ขนาดตัวอักษรเทียบความสูงภาพ · รูป: ความกว้างเทียบความกว้างภาพ */
  scale: number;
  rotation: number;
  opacity: number;
  text?: string;
  color?: string;
  box?: boolean;
  imageId?: string;
};

export type CutoutBg = 'transparent' | 'white' | 'black' | 'blur' | string;

export type PhotoState = {
  /** ไดคัท: หน้ากากเก็บในรายการรูปซ้อน (maskId) ใช้กับรูปต้นฉบับก่อนหมุน/ครอป */
  cutout?: { maskId: string; bg: CutoutBg } | null;
  rotate: 0 | 90 | 180 | 270;
  flipH: boolean;
  flipV: boolean;
  straighten: number;
  /** ส่วนที่เก็บไว้ (0..1 ของภาพหลังหมุน) */
  crop: Rect;
  cropAspect: string;
  adjust: Adjust;
  filter: FilterId;
  filterStrength: number;
  layers: Layer[];
};

export const initialPhotoState = (): PhotoState => ({
  rotate: 0,
  flipH: false,
  flipV: false,
  straighten: 0,
  crop: { x: 0, y: 0, w: 1, h: 1 },
  cropAspect: 'free',
  adjust: { ...ZERO_ADJUST },
  filter: 'none',
  filterStrength: 100,
  layers: [],
});

type Ctx2D = CanvasRenderingContext2D;

function makeCanvas(w: number, h: number) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

/** ขนาดภาพหลังหมุน 90° */
export function orientedSize(srcW: number, srcH: number, s: PhotoState) {
  return s.rotate % 180 === 0 ? { w: srcW, h: srcH } : { w: srcH, h: srcW };
}

/** ขั้นที่ 1: หมุน กลับด้าน ปรับเอียง (ขยายเล็กน้อยไม่ให้เห็นมุมว่าง) */
export function renderGeometry(src: CanvasImageSource, srcW: number, srcH: number, s: PhotoState, scale = 1) {
  const o = orientedSize(srcW, srcH, s);
  const c = makeCanvas(o.w * scale, o.h * scale);
  const ctx = c.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  const W = c.width;
  const H = c.height;
  const th = (s.straighten * Math.PI) / 180;
  const fill = th ? Math.max((W * Math.cos(Math.abs(th)) + H * Math.sin(Math.abs(th))) / W, (W * Math.sin(Math.abs(th)) + H * Math.cos(Math.abs(th))) / H) : 1;
  ctx.translate(W / 2, H / 2);
  ctx.rotate(th);
  ctx.scale(fill * (s.flipH ? -1 : 1), fill * (s.flipV ? -1 : 1));
  ctx.rotate((s.rotate * Math.PI) / 180);
  const dw = srcW * scale;
  const dh = srcH * scale;
  ctx.drawImage(src, -dw / 2, -dh / 2, dw, dh);
  return c;
}

/** ขั้นที่ 2: ครอป */
export function renderCrop(oriented: HTMLCanvasElement, crop: Rect, maxPixels = MAX_CANVAS_PIXELS) {
  let w = oriented.width * crop.w;
  let h = oriented.height * crop.h;
  let k = 1;
  if (w * h > maxPixels) k = Math.sqrt(maxPixels / (w * h));
  w = Math.max(1, Math.round(w * k));
  h = Math.max(1, Math.round(h * k));
  const c = makeCanvas(w, h);
  const ctx = c.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(oriented, oriented.width * crop.x, oriented.height * crop.y, oriented.width * crop.w, oriented.height * crop.h, 0, 0, w, h);
  return c;
}

export function effectiveAdjust(s: PhotoState): Adjust {
  const f = FILTERS[s.filter];
  const k = s.filterStrength / 100;
  const out = { ...s.adjust };
  for (const key of ADJUST_KEYS) out[key] = Math.max(-100, Math.min(100, out[key] + (f.adjust[key] ?? 0) * k));
  return out;
}

/** ขั้นที่ 3: ปรับแสงสี (คำนวณทีละจุดภาพ) */
export function applyAdjust(c: HTMLCanvasElement, s: PhotoState) {
  const a = effectiveAdjust(s);
  const tone = FILTERS[s.filter].tone;
  const toneK = s.filterStrength / 100;
  const isZero = ADJUST_KEYS.every((k) => Math.abs(a[k]) < 0.01) && !tone;
  if (isZero) return c;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  const W = c.width;
  const H = c.height;
  const img = ctx.getImageData(0, 0, W, H);
  const d = img.data;

  // ตารางแปลงค่าต่อสี: แสง ความสว่าง คอนทราสต์ จางสี
  const lut = new Float32Array(256);
  const exp = 2 ** (a.exposure / 50);
  const bright = (a.brightness / 100) * 0.25;
  const con = 1 + a.contrast / 100;
  const fade = a.fade / 100;
  for (let i = 0; i < 256; i++) {
    let v = (i / 255) * exp + bright;
    v = (v - 0.5) * con + 0.5;
    v = v * (1 - fade * 0.22) + fade * 0.12;
    lut[i] = v;
  }
  const sat = 1 + a.saturation / 100;
  const warm = (a.warmth / 100) * 0.12;
  const tint = (a.tint / 100) * 0.08;
  const hi = (a.highlights / 100) * 0.35;
  const sh = (a.shadows / 100) * 0.35;
  const vig = a.vignette / 100;
  const cx = W / 2;
  const cy = H / 2;
  const maxD = Math.hypot(cx, cy);

  for (let y = 0, p = 0; y < H; y++) {
    const dy = (y - cy) / maxD;
    for (let x = 0; x < W; x++, p += 4) {
      let r = lut[d[p]];
      let g = lut[d[p + 1]];
      let b = lut[d[p + 2]];
      const l = 0.299 * r + 0.587 * g + 0.114 * b;
      if (sh || hi) {
        const lc = Math.min(1, Math.max(0, l));
        const delta = sh * (1 - lc) * (1 - lc) + hi * lc * lc;
        r += delta;
        g += delta;
        b += delta;
      }
      if (sat !== 1) {
        const l2 = 0.299 * r + 0.587 * g + 0.114 * b;
        r = l2 + (r - l2) * sat;
        g = l2 + (g - l2) * sat;
        b = l2 + (b - l2) * sat;
      }
      if (tone === 'sepia') {
        const l3 = 0.299 * r + 0.587 * g + 0.114 * b;
        r = r * (1 - toneK) + (l3 * 1.07 + 0.08) * toneK;
        g = g * (1 - toneK) + (l3 * 0.95 + 0.03) * toneK;
        b = b * (1 - toneK) + (l3 * 0.78 - 0.02) * toneK;
      }
      r += warm;
      b -= warm;
      g -= tint;
      if (vig) {
        const dx = (x - cx) / maxD;
        const dd = dx * dx + dy * dy;
        const m = 1 - vig * Math.max(0, dd * 1.6 - 0.15);
        r *= m;
        g *= m;
        b *= m;
      }
      d[p] = r * 255;
      d[p + 1] = g * 255;
      d[p + 2] = b * 255;
    }
  }
  if (a.sharpen > 0) sharpen(d, W, H, a.sharpen / 100);
  ctx.putImageData(img, 0, 0);
  return c;
}

/** เพิ่มความคม (unsharp mask 3×3) */
function sharpen(d: Uint8ClampedArray, W: number, H: number, amount: number) {
  const src = new Uint8ClampedArray(d);
  const k = amount * 1.2;
  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      const p = (y * W + x) * 4;
      for (let ch = 0; ch < 3; ch++) {
        const i = p + ch;
        const blur = (src[i - 4] + src[i + 4] + src[i - W * 4] + src[i + W * 4] + src[i] * 4) / 8;
        d[i] = src[i] + (src[i] - blur) * k;
      }
    }
  }
}

export type LayerBox = { id: string; cx: number; cy: number; w: number; h: number; rotation: number };

/** ขั้นที่ 4: ข้อความและรูปซ้อน */
export function drawLayers(ctx: Ctx2D, W: number, H: number, layers: Layer[], images: Map<string, ImageBitmap>, selectedId?: string): LayerBox[] {
  const boxes: LayerBox[] = [];
  for (const L of layers) {
    ctx.save();
    ctx.globalAlpha = L.opacity;
    ctx.translate(L.x * W, L.y * H);
    ctx.rotate(L.rotation);
    let w = 0;
    let h = 0;
    if (L.kind === 'image') {
      const bmp = L.imageId ? images.get(L.imageId) : undefined;
      if (bmp) {
        w = L.scale * W;
        h = (w * bmp.height) / bmp.width;
        ctx.drawImage(bmp, -w / 2, -h / 2, w, h);
      }
    } else {
      const px = Math.max(6, L.scale * H);
      ctx.font = `700 ${px}px ${FONT}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const lines = (L.text || ' ').split('\n');
      const lh = px * 1.3;
      const tw = Math.max(...lines.map((l) => ctx.measureText(l).width));
      w = tw + px * 0.8;
      h = lh * lines.length + px * 0.4;
      const color = L.color ?? '#ffffff';
      const dark = color.toLowerCase() === '#000000';
      if (L.box) {
        ctx.fillStyle = dark ? 'rgba(255,255,255,0.85)' : 'rgba(0,0,0,0.6)';
        ctx.beginPath();
        ctx.roundRect?.(-w / 2, -h / 2, w, h, px * 0.25);
        if (!ctx.roundRect) ctx.rect(-w / 2, -h / 2, w, h);
        ctx.fill();
      }
      lines.forEach((l, i) => {
        const y = -((lines.length - 1) * lh) / 2 + i * lh;
        if (!L.box) {
          ctx.lineJoin = 'round';
          ctx.lineWidth = px * 0.14;
          ctx.strokeStyle = dark ? 'rgba(255,255,255,0.9)' : 'rgba(0,0,0,0.7)';
          ctx.strokeText(l, 0, y);
        }
        ctx.fillStyle = color;
        ctx.fillText(l, 0, y);
      });
    }
    if (selectedId === L.id) {
      ctx.globalAlpha = 1;
      ctx.setLineDash([Math.max(4, W / 150), Math.max(3, W / 250)]);
      ctx.lineWidth = Math.max(2, W / 400);
      ctx.strokeStyle = '#ff7a45';
      ctx.strokeRect(-w / 2, -h / 2, w, h);
    }
    ctx.restore();
    boxes.push({ id: L.id, cx: L.x * W, cy: L.y * H, w, h, rotation: L.rotation });
  }
  return boxes;
}

export function hitLayer(boxes: LayerBox[], x: number, y: number) {
  for (let i = boxes.length - 1; i >= 0; i--) {
    const b = boxes[i];
    const dx = x - b.cx;
    const dy = y - b.cy;
    const c = Math.cos(-b.rotation);
    const s = Math.sin(-b.rotation);
    const lx = dx * c - dy * s;
    const ly = dx * s + dy * c;
    if (Math.abs(lx) <= b.w / 2 + 6 && Math.abs(ly) <= b.h / 2 + 6) return b;
  }
  return null;
}

/** สร้างภาพผลลัพธ์ขนาดเต็ม */
export function renderFull(src0: ImageBitmap, s: PhotoState, images: Map<string, ImageBitmap>, maxSide = 0) {
  const mask = s.cutout ? images.get(s.cutout.maskId) : undefined;
  const src: CanvasImageSource & { width: number; height: number } = mask ? applyCutout(src0, mask, s.cutout!.bg) : src0;
  const o = orientedSize(src.width, src.height, s);
  // ไม่ให้เกินขีดจำกัดของ Safari ทั้งตอนหมุนและตอนครอป
  let scale = Math.min(1, Math.sqrt(MAX_CANVAS_PIXELS / (o.w * o.h)) * 0.999);
  if (maxSide) scale = Math.min(scale, maxSide / Math.max(o.w * s.crop.w, o.h * s.crop.h));
  const geo = renderGeometry(src, src.width, src.height, s, scale);
  const out = renderCrop(geo, s.crop);
  geo.width = geo.height = 0;
  applyAdjust(out, s);
  drawLayers(out.getContext('2d')!, out.width, out.height, s.layers, images);
  return out;
}

export function aspectValue(a: string, origW: number, origH: number): number | null {
  if (a === 'free') return null;
  if (a === 'original') return origW / origH;
  const [w, h] = a.split(':').map(Number);
  return w / h;
}

/** ปรับกรอบครอปให้ได้สัดส่วนที่เลือก (ใหญ่ที่สุด อยู่กลางภาพ) */
export function fitCropToAspect(crop: Rect, ratio: number | null, ow: number, oh: number): Rect {
  if (!ratio) return crop;
  // ratio คือ กว้าง/สูง ในหน่วยพิกเซล
  let w = 1;
  let h = (ow / ratio) / oh;
  if (h > 1) {
    h = 1;
    w = (oh * ratio) / ow;
  }
  const cx = crop.x + crop.w / 2;
  const cy = crop.y + crop.h / 2;
  const x = Math.min(1 - w, Math.max(0, cx - w / 2));
  const y = Math.min(1 - h, Math.max(0, cy - h / 2));
  return { x, y, w, h };
}

/** ใช้ผลไดคัทกับรูปต้นฉบับ: เก็บเฉพาะส่วนที่เลือก แล้วเติมพื้นหลังตามที่เลือก */
export function applyCutout(src: CanvasImageSource & { width: number; height: number }, mask: CanvasImageSource, bg: CutoutBg, maxPixels = MAX_CANVAS_PIXELS) {
  let w = src.width;
  let h = src.height;
  if (w * h > maxPixels) {
    const k = Math.sqrt(maxPixels / (w * h)) * 0.999;
    w = Math.round(w * k);
    h = Math.round(h * k);
  }
  const fg = makeCanvas(w, h);
  const fctx = fg.getContext('2d')!;
  fctx.drawImage(src, 0, 0, w, h);
  fctx.globalCompositeOperation = 'destination-in';
  fctx.drawImage(mask, 0, 0, w, h);
  if (bg === 'transparent') return fg;
  const out = makeCanvas(w, h);
  const ctx = out.getContext('2d')!;
  if (bg === 'blur') {
    // เบลอพื้นหลัง: ย่อเล็กแล้วขยายกลับ
    const k = Math.max(1, Math.round(Math.max(w, h) / 48));
    const small = makeCanvas(w / k, h / k);
    const sctx = small.getContext('2d')!;
    sctx.imageSmoothingQuality = 'high';
    sctx.drawImage(src, 0, 0, small.width, small.height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(small, 0, 0, w, h);
  } else {
    ctx.fillStyle = bg === 'white' ? '#ffffff' : bg === 'black' ? '#000000' : bg;
    ctx.fillRect(0, 0, w, h);
  }
  ctx.drawImage(fg, 0, 0);
  fg.width = fg.height = 0;
  return out;
}
