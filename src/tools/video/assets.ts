import { ALL_FORMATS, BlobSource, CanvasSink, Input } from 'mediabunny';
import { probe } from '../../media/probe';
import { decodeImage } from '../../media/image';
import { uid, type Asset } from './model';

export type Thumb = { t: number; url: string };

export type LoadedAsset = {
  meta: Asset;
  file: File;
  url: string;
  thumbs: Thumb[];
  image?: ImageBitmap;
};

export async function fileToAsset(file: File): Promise<Asset | null> {
  const info = await probe(file);
  if (info.error) return null;
  if (info.thumbUrl) URL.revokeObjectURL(info.thumbUrl);
  return {
    id: uid(),
    name: file.name,
    type: file.type,
    kind: info.kind === 'image' ? 'image' : info.hasVideo ? 'video' : 'audio',
    size: file.size,
    duration: info.duration ?? 0,
    width: info.width ?? 0,
    height: info.height ?? 0,
    hasAudio: info.hasAudio,
    hasVideo: info.kind === 'video' && info.hasVideo,
  };
}

/** เตรียมไฟล์ให้พร้อมใช้: ภาพย่อสำหรับไทม์ไลน์ และถอดรหัสรูปภาพไว้ล่วงหน้า */
export async function loadAsset(meta: Asset, file: File): Promise<LoadedAsset> {
  const la: LoadedAsset = { meta, file, url: URL.createObjectURL(file), thumbs: [] };
  if (meta.kind === 'image') {
    try {
      la.image = await decodeImage(file);
      la.thumbs = [{ t: 0, url: await bitmapThumb(la.image) }];
    } catch {
      /* ignore */
    }
  }
  return la;
}

async function bitmapThumb(bmp: ImageBitmap) {
  const h = 72;
  const w = Math.max(1, Math.round((bmp.width / bmp.height) * h));
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  c.getContext('2d')!.drawImage(bmp, 0, 0, w, h);
  return await new Promise<string>((res) => c.toBlob((b) => res(b ? URL.createObjectURL(b) : ''), 'image/jpeg', 0.7));
}

/** สร้างภาพย่อของวิดีโอเป็นช่วงๆ (เรียกทีหลังได้ ไม่ต้องรอ) */
export async function makeVideoThumbs(la: LoadedAsset, onUpdate: () => void) {
  if (la.meta.kind !== 'video' || la.thumbs.length) return;
  const input = new Input({ source: new BlobSource(la.file), formats: ALL_FORMATS });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track || !(await track.canDecode())) return;
    const sink = new CanvasSink(track, { height: 72, fit: 'contain', poolSize: 1 });
    const dur = la.meta.duration || (await input.computeDuration());
    const step = Math.min(10, Math.max(0.5, dur / 40));
    const stamps: number[] = [];
    for (let t = 0; t < dur; t += step) stamps.push(t);
    let last = performance.now();
    for await (const wc of sink.canvasesAtTimestamps(stamps)) {
      if (!wc) continue;
      const c = wc.canvas;
      let url: string;
      if ('convertToBlob' in c) url = URL.createObjectURL(await c.convertToBlob({ type: 'image/jpeg', quality: 0.6 }));
      else url = await new Promise<string>((res) => (c as HTMLCanvasElement).toBlob((b) => res(b ? URL.createObjectURL(b) : ''), 'image/jpeg', 0.6));
      la.thumbs.push({ t: wc.timestamp, url });
      if (performance.now() - last > 300) {
        onUpdate();
        last = performance.now();
      }
    }
    onUpdate();
  } catch (e) {
    console.warn('thumbs', e);
  } finally {
    input.dispose();
  }
}

export function thumbAt(thumbs: Thumb[], t: number) {
  if (!thumbs.length) return undefined;
  let best = thumbs[0];
  for (const th of thumbs) {
    if (th.t <= t + 0.01) best = th;
    else break;
  }
  return best.url;
}

export function releaseAsset(la: LoadedAsset) {
  URL.revokeObjectURL(la.url);
  la.thumbs.forEach((t) => URL.revokeObjectURL(t.url));
  la.image?.close();
}
