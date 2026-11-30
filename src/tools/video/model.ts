/** โครงสร้างข้อมูลของงานตัดต่อ และคำสั่งแก้ไขต่างๆ (ทุกคำสั่งคืนค่าใหม่ ไม่แก้ของเดิม เพื่อให้กดย้อนกลับได้) */

export type AssetKind = 'video' | 'image' | 'audio';

export type Asset = {
  id: string;
  name: string;
  type: string;
  kind: AssetKind;
  size: number;
  duration: number;
  width: number;
  height: number;
  hasAudio: boolean;
  hasVideo: boolean;
};

export type Fit = 'contain' | 'cover';

export type Clip = {
  id: string;
  assetId: string;
  /** วินาทีในไฟล์ต้นฉบับ (รูปภาพ: in = 0, out = ระยะเวลาที่แสดง) */
  in: number;
  out: number;
  muted: boolean;
  volume: number;
  fit: Fit;
};

export type AudioClip = {
  id: string;
  assetId: string;
  /** เริ่มที่วินาทีเท่าไรบนไทม์ไลน์ */
  start: number;
  in: number;
  out: number;
  volume: number;
  source: 'separated' | 'music';
};

export type TextStyle = 'title' | 'subtitle' | 'label';

export type TextItem = {
  id: string;
  text: string;
  start: number;
  end: number;
  style: TextStyle;
  /** ตำแหน่งกึ่งกลางข้อความ 0..1 ของความกว้าง/สูงภาพ */
  x: number;
  y: number;
  /** ขนาดตัวอักษรเทียบกับความสูงภาพ */
  size: number;
  color: string;
  box: boolean;
};

export type Aspect = '16:9' | '9:16' | '1:1' | '4:5' | '4:3';

export type Project = {
  id: string;
  name: string;
  created: number;
  updated: number;
  aspect: Aspect;
  clips: Clip[];
  audio: AudioClip[];
  texts: TextItem[];
  thumb?: string;
};

export const IMAGE_DEFAULT_SEC = 3;
export const MIN_LEN = 0.1;

export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

export function newProject(name: string): Project {
  const now = Date.now();
  return { id: uid(), name, created: now, updated: now, aspect: '16:9', clips: [], audio: [], texts: [] };
}

export const clipLen = (c: Clip) => c.out - c.in;

/** ตำแหน่งเริ่ม/จบของแต่ละคลิปบนไทม์ไลน์ (คลิปเรียงต่อกันไม่มีช่องว่าง) */
export function layout(p: Project) {
  let t = 0;
  return p.clips.map((c) => {
    const start = t;
    t += clipLen(c);
    return { clip: c, start, end: t };
  });
}

export function totalDuration(p: Project) {
  return p.clips.reduce((a, c) => a + clipLen(c), 0);
}

export function clipAt(p: Project, t: number) {
  const l = layout(p);
  for (const item of l) if (t >= item.start && t < item.end) return item;
  return l.length && t >= l[l.length - 1].end - 1e-6 ? l[l.length - 1] : null;
}

export function aspectRatio(a: Aspect) {
  const [w, h] = a.split(':').map(Number);
  return w / h;
}

/** ขนาดภาพผลลัพธ์จากสัดส่วนและความละเอียดด้านสั้น */
export function outputSize(a: Aspect, short: number) {
  const r = aspectRatio(a);
  const even = (n: number) => Math.round(n / 2) * 2;
  return r >= 1 ? { width: even(short * r), height: short } : { width: short, height: even(short / r) };
}

export function guessAspect(w: number, h: number): Aspect {
  const r = w / h;
  const options: [Aspect, number][] = [
    ['16:9', 16 / 9],
    ['9:16', 9 / 16],
    ['1:1', 1],
    ['4:5', 4 / 5],
    ['4:3', 4 / 3],
  ];
  return options.reduce((best, cur) => (Math.abs(cur[1] - r) < Math.abs(best[1] - r) ? cur : best))[0];
}

// ---------- คำสั่งแก้ไข ----------

export function addClips(p: Project, assets: Asset[], atIndex?: number): Project {
  const created = assets
    .filter((a) => a.kind !== 'audio')
    .map<Clip>((a) => ({
      id: uid(),
      assetId: a.id,
      in: 0,
      out: a.kind === 'image' ? IMAGE_DEFAULT_SEC : a.duration,
      muted: false,
      volume: 1,
      fit: 'contain',
    }));
  const clips = [...p.clips];
  clips.splice(atIndex ?? clips.length, 0, ...created);
  let aspect = p.aspect;
  if (p.clips.length === 0) {
    const first = assets.find((a) => a.kind !== 'audio' && a.width && a.height);
    if (first) aspect = guessAspect(first.width, first.height);
  }
  return { ...p, clips, aspect };
}

export function addMusic(p: Project, asset: Asset, start: number): Project {
  const a: AudioClip = { id: uid(), assetId: asset.id, start, in: 0, out: asset.duration, volume: 1, source: 'music' };
  return { ...p, audio: [...p.audio, a] };
}

/** แยกคลิปตรงเวลา t (ถ้าไม่ระบุ id จะเลือกคลิปวิดีโอที่อยู่ใต้เส้นตำแหน่ง) */
export function splitAt(p: Project, t: number, id?: string): { project: Project; newId?: string } {
  const audio = p.audio.find((a) => a.id === id);
  if (audio) {
    const local = t - audio.start;
    if (local <= MIN_LEN || local >= audio.out - audio.in - MIN_LEN) return { project: p };
    const second: AudioClip = { ...audio, id: uid(), start: t, in: audio.in + local };
    return {
      project: { ...p, audio: p.audio.flatMap((a) => (a.id === audio.id ? [{ ...a, out: a.in + local }, second] : [a])) },
      newId: second.id,
    };
  }
  const text = p.texts.find((x) => x.id === id);
  if (text) {
    if (t <= text.start + MIN_LEN || t >= text.end - MIN_LEN) return { project: p };
    const second: TextItem = { ...text, id: uid(), start: t };
    return { project: { ...p, texts: p.texts.flatMap((x) => (x.id === text.id ? [{ ...x, end: t }, second] : [x])) }, newId: second.id };
  }
  const item = layout(p).find((l) => (id ? l.clip.id === id : t > l.start && t < l.end));
  if (!item) return { project: p };
  const local = t - item.start;
  if (local <= MIN_LEN || local >= clipLen(item.clip) - MIN_LEN) return { project: p };
  const c = item.clip;
  const second: Clip = { ...c, id: uid(), in: c.in + local };
  return {
    project: { ...p, clips: p.clips.flatMap((x) => (x.id === c.id ? [{ ...x, out: c.in + local }, second] : [x])) },
    newId: second.id,
  };
}

/** ตัดส่วนหน้า (ก่อนเส้นตำแหน่ง) หรือส่วนหลัง (หลังเส้นตำแหน่ง) ของคลิปทิ้ง */
export function trimTo(p: Project, id: string, t: number, side: 'start' | 'end'): Project {
  const item = layout(p).find((l) => l.clip.id === id);
  if (item) {
    const local = Math.min(Math.max(t - item.start, 0), clipLen(item.clip));
    const c = item.clip;
    const next = side === 'start' ? { ...c, in: Math.min(c.in + local, c.out - MIN_LEN) } : { ...c, out: Math.max(c.in + local, c.in + MIN_LEN) };
    return { ...p, clips: p.clips.map((x) => (x.id === id ? next : x)) };
  }
  const a = p.audio.find((x) => x.id === id);
  if (a) {
    const local = Math.min(Math.max(t - a.start, 0), a.out - a.in);
    const next =
      side === 'start'
        ? { ...a, start: a.start + Math.min(local, a.out - a.in - MIN_LEN), in: Math.min(a.in + local, a.out - MIN_LEN) }
        : { ...a, out: Math.max(a.in + local, a.in + MIN_LEN) };
    return { ...p, audio: p.audio.map((x) => (x.id === id ? next : x)) };
  }
  const tx = p.texts.find((x) => x.id === id);
  if (tx) {
    const next = side === 'start' ? { ...tx, start: Math.min(t, tx.end - MIN_LEN) } : { ...tx, end: Math.max(t, tx.start + MIN_LEN) };
    return { ...p, texts: p.texts.map((x) => (x.id === id ? next : x)) };
  }
  return p;
}

export function moveClip(p: Project, id: string, toIndex: number): Project {
  const from = p.clips.findIndex((c) => c.id === id);
  if (from < 0) return p;
  const to = Math.max(0, Math.min(p.clips.length - 1, toIndex));
  if (from === to) return p;
  const clips = [...p.clips];
  const [c] = clips.splice(from, 1);
  clips.splice(to, 0, c);
  return { ...p, clips };
}

export function removeItem(p: Project, id: string): Project {
  return {
    ...p,
    clips: p.clips.filter((c) => c.id !== id),
    audio: p.audio.filter((a) => a.id !== id),
    texts: p.texts.filter((x) => x.id !== id),
  };
}

export function duplicateItem(p: Project, id: string): { project: Project; newId?: string } {
  const ci = p.clips.findIndex((c) => c.id === id);
  if (ci >= 0) {
    const copy = { ...p.clips[ci], id: uid() };
    const clips = [...p.clips];
    clips.splice(ci + 1, 0, copy);
    return { project: { ...p, clips }, newId: copy.id };
  }
  const a = p.audio.find((x) => x.id === id);
  if (a) {
    const copy = { ...a, id: uid(), start: a.start + (a.out - a.in) };
    return { project: { ...p, audio: [...p.audio, copy] }, newId: copy.id };
  }
  const tx = p.texts.find((x) => x.id === id);
  if (tx) {
    const len = tx.end - tx.start;
    const copy = { ...tx, id: uid(), start: tx.end, end: tx.end + len };
    return { project: { ...p, texts: [...p.texts, copy] }, newId: copy.id };
  }
  return { project: p };
}

/** แยกเสียงของคลิปวิดีโอออกมาเป็นแทร็กเสียงต่างหาก แล้วปิดเสียงในคลิป */
export function separateAudio(p: Project, id: string): { project: Project; newId?: string } {
  const item = layout(p).find((l) => l.clip.id === id);
  if (!item) return { project: p };
  const c = item.clip;
  const a: AudioClip = { id: uid(), assetId: c.assetId, start: item.start, in: c.in, out: c.out, volume: c.volume, source: 'separated' };
  return {
    project: { ...p, clips: p.clips.map((x) => (x.id === id ? { ...x, muted: true } : x)), audio: [...p.audio, a] },
    newId: a.id,
  };
}

export function updateClip(p: Project, id: string, patch: Partial<Clip>): Project {
  return { ...p, clips: p.clips.map((c) => (c.id === id ? { ...c, ...patch } : c)) };
}
export function updateAudio(p: Project, id: string, patch: Partial<AudioClip>): Project {
  return { ...p, audio: p.audio.map((c) => (c.id === id ? { ...c, ...patch } : c)) };
}
export function updateText(p: Project, id: string, patch: Partial<TextItem>): Project {
  return { ...p, texts: p.texts.map((c) => (c.id === id ? { ...c, ...patch } : c)) };
}

export const TEXT_PRESETS: Record<TextStyle, Omit<TextItem, 'id' | 'text' | 'start' | 'end'>> = {
  title: { style: 'title', x: 0.5, y: 0.45, size: 0.1, color: '#ffffff', box: false },
  subtitle: { style: 'subtitle', x: 0.5, y: 0.88, size: 0.055, color: '#ffffff', box: true },
  label: { style: 'label', x: 0.5, y: 0.12, size: 0.06, color: '#ffd400', box: true },
};

export function addText(p: Project, style: TextStyle, text: string, start: number, len = 3): { project: Project; newId: string } {
  const total = totalDuration(p);
  const s = Math.max(0, Math.min(start, Math.max(0, total - MIN_LEN)));
  const item: TextItem = { id: uid(), text, start: s, end: Math.max(s + MIN_LEN, total ? Math.min(s + len, total) : s + len), ...TEXT_PRESETS[style] };
  return { project: { ...p, texts: [...p.texts, item] }, newId: item.id };
}

// ---------- ซับไตเติลไฟล์ .srt ----------

function parseTime(s: string) {
  const m = /(\d+):(\d+):(\d+)[,.](\d+)/.exec(s.trim());
  if (!m) return NaN;
  return +m[1] * 3600 + +m[2] * 60 + +m[3] + +m[4].padEnd(3, '0').slice(0, 3) / 1000;
}

export function parseSrt(src: string): { start: number; end: number; text: string }[] {
  const out: { start: number; end: number; text: string }[] = [];
  const blocks = src.replace(/\r/g, '').replace(/^﻿/, '').split(/\n\s*\n/);
  for (const b of blocks) {
    const lines = b.split('\n').filter((l) => l.trim() !== '');
    const ti = lines.findIndex((l) => l.includes('-->'));
    if (ti < 0) continue;
    const [a, z] = lines[ti].split('-->');
    const start = parseTime(a);
    const end = parseTime(z);
    const text = lines
      .slice(ti + 1)
      .join('\n')
      .replace(/<[^>]+>/g, '')
      .trim();
    if (isFinite(start) && isFinite(end) && end > start && text) out.push({ start, end, text });
  }
  return out;
}

function fmtSrtTime(t: number) {
  const ms = Math.round(t * 1000);
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  const r = ms % 1000;
  const p = (n: number, l = 2) => String(n).padStart(l, '0');
  return `${p(h)}:${p(m)}:${p(s)},${p(r, 3)}`;
}

export function toSrt(texts: TextItem[]) {
  return [...texts]
    .sort((a, b) => a.start - b.start)
    .map((t, i) => `${i + 1}\n${fmtSrtTime(t.start)} --> ${fmtSrtTime(t.end)}\n${t.text}\n`)
    .join('\n');
}

export function importSrt(p: Project, src: string): { project: Project; count: number } {
  const items = parseSrt(src).map<TextItem>((s) => ({ id: uid(), text: s.text, start: s.start, end: s.end, ...TEXT_PRESETS.subtitle }));
  return { project: { ...p, texts: [...p.texts, ...items] }, count: items.length };
}
