/** วาดภาพหนึ่งเฟรมของงานตัดต่อ ใช้ร่วมกันทั้งตอนดูตัวอย่างและตอนส่งออก */
import type { Fit, TextItem } from './model';

export const FONT = '"IBM Plex Sans Thai", "Noto Sans Thai", -apple-system, system-ui, sans-serif';

export function drawMedia(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  W: number,
  H: number,
  src: CanvasImageSource | null,
  sw: number,
  sh: number,
  fit: Fit,
) {
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, W, H);
  if (!src || !sw || !sh) return;
  const scale = fit === 'cover' ? Math.max(W / sw, H / sh) : Math.min(W / sw, H / sh);
  const dw = sw * scale;
  const dh = sh * scale;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, (W - dw) / 2, (H - dh) / 2, dw, dh);
}

export type TextBox = { id: string; x: number; y: number; w: number; h: number };

function wrapLines(ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, text: string, maxW: number) {
  const out: string[] = [];
  for (const para of text.split('\n')) {
    // ภาษาไทยไม่มีช่องว่างระหว่างคำ ตัดตามตัวอักษรเมื่อยาวเกิน
    const seg = typeof Intl !== 'undefined' && 'Segmenter' in Intl ? new Intl.Segmenter('th', { granularity: 'word' }) : null;
    const words = seg ? Array.from(seg.segment(para), (s) => s.segment) : para.split(/(\s+)/);
    let line = '';
    for (const w of words) {
      const test = line + w;
      if (ctx.measureText(test).width > maxW && line) {
        out.push(line.trimEnd());
        line = w.trimStart();
      } else line = test;
    }
    out.push(line);
  }
  return out;
}

export function drawTexts(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  W: number,
  H: number,
  texts: TextItem[],
  t: number,
  highlightId?: string,
): TextBox[] {
  const boxes: TextBox[] = [];
  for (const item of texts) {
    if (t < item.start || t >= item.end || !item.text.trim()) continue;
    const px = Math.max(8, item.size * H);
    const weight = item.style === 'subtitle' ? 600 : 700;
    ctx.font = `${weight} ${px}px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const lines = wrapLines(ctx, item.text, W * 0.9);
    const lineH = px * 1.35;
    const tw = Math.max(...lines.map((l) => ctx.measureText(l).width));
    const th = lineH * lines.length;
    const cx = item.x * W;
    const cy = item.y * H;
    const padX = px * 0.45;
    const padY = px * 0.2;
    const box = { id: item.id, x: cx - tw / 2 - padX, y: cy - th / 2 - padY, w: tw + padX * 2, h: th + padY * 2 };
    if (item.box) {
      ctx.fillStyle = item.color.toLowerCase() === '#000000' ? 'rgba(255,255,255,0.85)' : 'rgba(0,0,0,0.62)';
      roundRect(ctx, box.x, box.y, box.w, box.h, px * 0.25);
      ctx.fill();
    }
    lines.forEach((l, i) => {
      const y = cy - th / 2 + lineH * (i + 0.5);
      if (!item.box) {
        ctx.lineJoin = 'round';
        ctx.lineWidth = px * 0.14;
        ctx.strokeStyle = item.color.toLowerCase() === '#000000' ? 'rgba(255,255,255,0.9)' : 'rgba(0,0,0,0.75)';
        ctx.strokeText(l, cx, y);
      }
      ctx.fillStyle = item.color;
      ctx.fillText(l, cx, y);
    });
    if (highlightId === item.id) {
      ctx.save();
      ctx.setLineDash([px * 0.3, px * 0.2]);
      ctx.lineWidth = Math.max(2, H / 300);
      ctx.strokeStyle = '#ff7a45';
      ctx.strokeRect(box.x, box.y, box.w, box.h);
      ctx.restore();
    }
    boxes.push(box);
  }
  return boxes;
}

function roundRect(ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export async function ensureFonts() {
  try {
    await Promise.all([
      document.fonts.load(`700 40px "IBM Plex Sans Thai"`, 'กขค abc'),
      document.fonts.load(`600 40px "IBM Plex Sans Thai"`, 'กขค abc'),
    ]);
  } catch {
    /* ใช้ฟอนต์ของเครื่องแทน */
  }
}
