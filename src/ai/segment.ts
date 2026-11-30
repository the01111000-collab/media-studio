/**
 * ไดคัท
 * - คนอัตโนมัติ: MODNet
 * - แตะเลือกวัตถุ: SlimSAM (แตะจุดที่อยากได้ / จุดที่ไม่อยากได้)
 * ผลลัพธ์เป็นผืนภาพขนาดเท่ารูป: ส่วนที่เลือกทึบ ส่วนอื่นโปร่งใส
 */
import type * as OrtNS from 'onnxruntime-web';
import { getSession, loadOrt, nextFrame, type LoadProgress } from './runtime';

function canvas(w: number, h: number) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

/** แปลงค่าความน่าจะเป็น (0..1) ขนาด mw×mh เป็นหน้ากากขนาด W×H */
function probsToMask(probs: Float32Array, mw: number, mh: number, W: number, H: number, crop?: { w: number; h: number }) {
  const small = canvas(mw, mh);
  const sctx = small.getContext('2d')!;
  const id = sctx.createImageData(mw, mh);
  for (let i = 0; i < mw * mh; i++) {
    id.data[i * 4] = 255;
    id.data[i * 4 + 1] = 255;
    id.data[i * 4 + 2] = 255;
    id.data[i * 4 + 3] = Math.max(0, Math.min(255, probs[i] * 255));
  }
  sctx.putImageData(id, 0, 0);
  const out = canvas(W, H);
  const octx = out.getContext('2d')!;
  octx.imageSmoothingQuality = 'high';
  octx.drawImage(small, 0, 0, crop?.w ?? mw, crop?.h ?? mh, 0, 0, W, H);
  return out;
}

/** ไดคัทคนอัตโนมัติ */
export async function autoPersonMask(src: CanvasImageSource & { width: number; height: number }, outW: number, outH: number, onProgress?: LoadProgress) {
  const ort = await loadOrt();
  const session = await getSession('modnet', onProgress);
  await nextFrame();
  // ด้านสั้น 512 และหาร 32 ลงตัว
  const k = 512 / Math.min(src.width, src.height);
  const w = Math.max(32, Math.round((src.width * k) / 32) * 32);
  const h = Math.max(32, Math.round((src.height * k) / 32) * 32);
  const c = canvas(w, h);
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(src, 0, 0, w, h);
  const d = ctx.getImageData(0, 0, w, h).data;
  const n = w * h;
  const input = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) {
    input[i] = (d[i * 4] / 255 - 0.5) / 0.5;
    input[n + i] = (d[i * 4 + 1] / 255 - 0.5) / 0.5;
    input[2 * n + i] = (d[i * 4 + 2] / 255 - 0.5) / 0.5;
  }
  const out = await session.run({ [session.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, h, w]) });
  const matte = out[session.outputNames[0]].data as Float32Array;
  return probsToMask(matte, w, h, outW, outH);
}

export type SamPoint = { x: number; y: number; positive: boolean };

/** แตะเลือกวัตถุ: ถอดรหัสรูปครั้งเดียว แล้วแตะกี่ครั้งก็ได้ */
export class SamSelector {
  private emb: OrtNS.Tensor | null = null;
  private pos: OrtNS.Tensor | null = null;
  private scale = 1;
  private constructor(
    private ort: typeof OrtNS,
    private decoder: OrtNS.InferenceSession,
    private srcW: number,
    private srcH: number,
  ) {}

  static async create(src: CanvasImageSource & { width: number; height: number }, onProgress?: LoadProgress) {
    const ort = (await loadOrt()) as unknown as typeof OrtNS;
    // โหลดสองไฟล์ รวมความคืบหน้า
    let a = 0;
    let b = 0;
    const report = () => onProgress?.(a + b, 14);
    const [encoder, decoder] = await Promise.all([
      getSession('samEncoder', (got) => {
        a = got;
        report();
      }),
      getSession('samDecoder', (got) => {
        b = got;
        report();
      }),
    ]);
    await nextFrame();
    const s = new SamSelector(ort, decoder, src.width, src.height);
    await s.encode(encoder, src);
    return s;
  }

  private async encode(encoder: OrtNS.InferenceSession, src: CanvasImageSource & { width: number; height: number }) {
    const S = 1024;
    this.scale = S / Math.max(this.srcW, this.srcH);
    const w = Math.round(this.srcW * this.scale);
    const h = Math.round(this.srcH * this.scale);
    const c = canvas(S, S);
    const ctx = c.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(src, 0, 0, w, h);
    const d = ctx.getImageData(0, 0, S, S).data;
    const n = S * S;
    const mean = [0.485, 0.456, 0.406];
    const std = [0.229, 0.224, 0.225];
    const input = new Float32Array(3 * n);
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        const i = y * S + x;
        // ส่วนที่เติมขอบ (นอกรูป) เป็น 0 ตามแบบของ SAM
        if (x >= w || y >= h) continue;
        for (let ch = 0; ch < 3; ch++) input[ch * n + i] = (d[i * 4 + ch] / 255 - mean[ch]) / std[ch];
      }
    }
    const out = await encoder.run({ pixel_values: new this.ort.Tensor('float32', input, [1, 3, S, S]) });
    this.emb = out.image_embeddings;
    this.pos = out.image_positional_embeddings;
  }

  /** จุดเป็นพิกัดของรูปต้นฉบับ คืนหน้ากากขนาด outW×outH */
  async mask(points: SamPoint[], outW: number, outH: number) {
    if (!this.emb || !this.pos || !points.length) return null;
    const pts = new Float32Array(points.length * 2);
    const labels = new BigInt64Array(points.length);
    points.forEach((p, i) => {
      pts[i * 2] = p.x * this.scale;
      pts[i * 2 + 1] = p.y * this.scale;
      labels[i] = p.positive ? 1n : 0n;
    });
    const out = await this.decoder.run({
      input_points: new this.ort.Tensor('float32', pts, [1, 1, points.length, 2]),
      input_labels: new this.ort.Tensor('int64', labels, [1, 1, points.length]),
      image_embeddings: this.emb,
      image_positional_embeddings: this.pos,
    });
    const scores = out.iou_scores.data as Float32Array;
    let best = 0;
    for (let i = 1; i < 3; i++) if (scores[i] > scores[best]) best = i;
    const all = out.pred_masks.data as Float32Array;
    const M = 256;
    const probs = new Float32Array(M * M);
    for (let i = 0; i < M * M; i++) probs[i] = 1 / (1 + Math.exp(-all[best * M * M + i] * 4));
    // หน้ากาก 256×256 ครอบทั้งผืน 1024×1024 ตัดเฉพาะส่วนที่เป็นรูป
    const cw = (this.srcW * this.scale * M) / 1024;
    const ch = (this.srcH * this.scale * M) / 1024;
    return probsToMask(probs, M, M, outW, outH, { w: cw, h: ch });
  }
}
