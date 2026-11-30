/**
 * ลบสิ่งที่ระบาย แล้วเติมภาพแทน
 * - AI (MI-GAN): ทำเฉพาะบริเวณรอบๆ ส่วนที่ระบาย ย่อให้ไม่เกิน 640px เพื่อความเร็ว แล้ววางกลับเฉพาะส่วนที่ระบาย
 * - สำรอง (ไม่ใช้ AI): ค่อยๆ เติมสีจากขอบเข้าไปด้านใน เหมาะกับพื้นเรียบ/ลายน้ำเล็ก และใช้กับวิดีโอทีละเฟรม
 */
import { getSession, loadOrt, nextFrame, type LoadProgress } from './runtime';

type Box = { x: number; y: number; w: number; h: number };

/** หากรอบของส่วนที่ระบาย (ค่าความทึบ > 0) */
export function maskBounds(mask: HTMLCanvasElement): Box | null {
  const ctx = mask.getContext('2d', { willReadFrequently: true })!;
  const { width: W, height: H } = mask;
  const d = ctx.getImageData(0, 0, W, H).data;
  let x0 = W;
  let y0 = H;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (d[(y * W + x) * 4 + 3] > 10) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

function expand(b: Box, W: number, H: number): Box {
  const m = Math.max(48, Math.round(Math.max(b.w, b.h) * 0.6));
  const x = Math.max(0, b.x - m);
  const y = Math.max(0, b.y - m);
  return { x, y, w: Math.min(W, b.x + b.w + m) - x, h: Math.min(H, b.y + b.h + m) - y };
}

function canvas(w: number, h: number) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

/**
 * image: ภาพที่จะแก้ (ถูกแก้ทับ) · mask: ผืนขนาดเดียวกัน ส่วนที่ระบายมีความทึบ
 * คืนค่า 'ai' หรือ 'basic' ตามวิธีที่ใช้ได้จริง
 */
export async function inpaint(image: HTMLCanvasElement, mask: HTMLCanvasElement, onProgress?: LoadProgress, preferBasic = false): Promise<'ai' | 'basic'> {
  const W = image.width;
  const H = image.height;
  const b0 = maskBounds(mask);
  if (!b0) return 'basic';
  const region = expand(b0, W, H);
  const scale = Math.min(1, 640 / Math.max(region.w, region.h));
  const rw = Math.max(8, Math.round(region.w * scale));
  const rh = Math.max(8, Math.round(region.h * scale));

  // ภาพและหน้ากากของบริเวณนั้น (ย่อแล้ว)
  const img = canvas(rw, rh);
  const ictx = img.getContext('2d', { willReadFrequently: true })!;
  ictx.drawImage(image, region.x, region.y, region.w, region.h, 0, 0, rw, rh);
  const msk = canvas(rw, rh);
  const mctx = msk.getContext('2d', { willReadFrequently: true })!;
  mctx.drawImage(mask, region.x, region.y, region.w, region.h, 0, 0, rw, rh);
  const md = mctx.getImageData(0, 0, rw, rh).data;
  const hole = new Uint8Array(rw * rh);
  for (let i = 0; i < rw * rh; i++) hole[i] = md[i * 4 + 3] > 10 ? 1 : 0;
  dilate(hole, rw, rh, 4);

  const pix = ictx.getImageData(0, 0, rw, rh);
  let used: 'ai' | 'basic' = 'basic';
  if (!preferBasic) {
    try {
      const ort = await loadOrt();
      const session = await getSession('migan', onProgress);
      await nextFrame();
      const n = rw * rh;
      const chw = new Uint8Array(3 * n);
      const m = new Uint8Array(n);
      for (let i = 0; i < n; i++) {
        chw[i] = pix.data[i * 4];
        chw[n + i] = pix.data[i * 4 + 1];
        chw[2 * n + i] = pix.data[i * 4 + 2];
        // ตัว AI นี้: 0 = ส่วนที่ต้องเติม, 255 = ส่วนที่เก็บไว้
        m[i] = hole[i] ? 0 : 255;
      }
      const out = await session.run({
        image: new ort.Tensor('uint8', chw, [1, 3, rh, rw]),
        mask: new ort.Tensor('uint8', m, [1, 1, rh, rw]),
      });
      const r = out[session.outputNames[0]].data as Uint8Array;
      const orig = new Uint8ClampedArray(pix.data);
      for (let i = 0; i < n; i++) {
        if (!hole[i]) continue;
        pix.data[i * 4] = r[i];
        pix.data[i * 4 + 1] = r[n + i];
        pix.data[i * 4 + 2] = r[2 * n + i];
      }
      matchSeams(pix.data, orig, hole, rw, rh);
      used = 'ai';
    } catch (e) {
      console.warn('AI inpaint failed, using basic fill', e);
    }
  }
  if (used === 'basic') diffuseFill(pix.data, hole, rw, rh);
  ictx.putImageData(pix, 0, 0);

  // วางกลับเฉพาะส่วนที่ระบาย (ขอบนุ่มเล็กน้อย)
  const soft = canvas(rw, rh);
  const sctx = soft.getContext('2d')!;
  const sd = sctx.createImageData(rw, rh);
  for (let i = 0; i < rw * rh; i++) sd.data[i * 4 + 3] = hole[i] ? 255 : 0;
  sctx.putImageData(sd, 0, 0);
  // ขอบนุ่ม: ย่อหน้ากากแล้วขยายกลับ ให้รอยต่อค่อยๆ จางลง ไม่เป็นเส้นสี่เหลี่ยม
  const f = Math.max(2, Math.round(Math.max(rw, rh) / 90));
  const tiny = canvas(rw / f, rh / f);
  const tctx = tiny.getContext('2d')!;
  tctx.imageSmoothingQuality = 'high';
  tctx.drawImage(soft, 0, 0, tiny.width, tiny.height);
  const feather = canvas(region.w, region.h);
  const fctx = feather.getContext('2d')!;
  fctx.imageSmoothingQuality = 'high';
  fctx.drawImage(tiny, 0, 0, region.w, region.h);
  fctx.drawImage(soft, 0, 0, region.w, region.h);
  const patch = canvas(region.w, region.h);
  const pctx = patch.getContext('2d')!;
  pctx.imageSmoothingQuality = 'high';
  pctx.drawImage(img, 0, 0, region.w, region.h);
  pctx.globalCompositeOperation = 'destination-in';
  pctx.drawImage(feather, 0, 0);
  image.getContext('2d')!.drawImage(patch, region.x, region.y);
  return used;
}

/**
 * ปรับสีส่วนที่ AI เติมให้กลืนกับขอบรอบๆ: วัดความต่างของสีตรงรอยต่อ
 * แล้วค่อยๆ เกลี่ยความต่างนั้นเข้าไปด้านใน (สีจะต่อเนื่อง ไม่เห็นเป็นกรอบ)
 */
function matchSeams(d: Uint8ClampedArray, orig: Uint8ClampedArray, hole: Uint8Array, w: number, h: number) {
  const diff = new Uint8ClampedArray(w * h * 4).fill(128);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (hole[i]) continue;
      let r = 0;
      let g = 0;
      let b = 0;
      let c = 0;
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1]) {
        if (j < 0 || !hole[j]) continue;
        r += d[j * 4];
        g += d[j * 4 + 1];
        b += d[j * 4 + 2];
        c++;
      }
      if (!c) continue;
      diff[i * 4] = 128 + (orig[i * 4] - r / c);
      diff[i * 4 + 1] = 128 + (orig[i * 4 + 1] - g / c);
      diff[i * 4 + 2] = 128 + (orig[i * 4 + 2] - b / c);
    }
  }
  diffuseFill(diff, hole, w, h);
  for (let i = 0; i < w * h; i++) {
    if (!hole[i]) continue;
    d[i * 4] += diff[i * 4] - 128;
    d[i * 4 + 1] += diff[i * 4 + 1] - 128;
    d[i * 4 + 2] += diff[i * 4 + 2] - 128;
  }
}

function dilate(m: Uint8Array, w: number, h: number, r: number) {
  for (let pass = 0; pass < r; pass++) {
    const src = m.slice();
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (src[i]) continue;
        if ((x > 0 && src[i - 1]) || (x < w - 1 && src[i + 1]) || (y > 0 && src[i - w]) || (y < h - 1 && src[i + w])) m[i] = 1;
      }
    }
  }
}

/** เติมสีจากขอบเข้าไปด้านใน (ไม่ใช้ AI) */
export function diffuseFill(d: Uint8ClampedArray, hole: Uint8Array, w: number, h: number) {
  const known = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) known[i] = hole[i] ? 0 : 1;
  let remaining = hole.reduce((a, b) => a + b, 0);
  let guard = 0;
  // เติมทีละชั้นจากขอบ
  while (remaining > 0 && guard++ < 4000) {
    const fill: number[] = [];
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (known[i]) continue;
        let r = 0;
        let g = 0;
        let b = 0;
        let n = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= h) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx;
            if (xx < 0 || xx >= w || (!dx && !dy)) continue;
            const j = yy * w + xx;
            if (!known[j]) continue;
            const wt = dx && dy ? 0.7 : 1;
            r += d[j * 4] * wt;
            g += d[j * 4 + 1] * wt;
            b += d[j * 4 + 2] * wt;
            n += wt;
          }
        }
        if (n > 0) {
          d[i * 4] = r / n;
          d[i * 4 + 1] = g / n;
          d[i * 4 + 2] = b / n;
          fill.push(i);
        }
      }
    }
    if (!fill.length) break;
    for (const i of fill) known[i] = 1;
    remaining -= fill.length;
  }
  // เกลี่ยให้เนียน
  for (let pass = 0; pass < 3; pass++) {
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        if (!hole[i]) continue;
        for (let c = 0; c < 3; c++) {
          d[i * 4 + c] = (d[(i - 1) * 4 + c] + d[(i + 1) * 4 + c] + d[(i - w) * 4 + c] + d[(i + w) * 4 + c]) / 4;
        }
      }
    }
  }
}
