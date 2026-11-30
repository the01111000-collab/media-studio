import { ALL_FORMATS, BlobSource, CanvasSink, Input } from 'mediabunny';
import type { Kind, MediaInfo } from './types';
import { decodeImage } from './image';

const VIDEO_EXT = ['mp4', 'mov', 'm4v', 'webm', 'mkv', 'avi', 'flv', 'wmv', '3gp', '3g2', 'ts', 'mts', 'm2ts', 'mpg', 'mpeg', 'ogv', 'vob', 'asf', 'f4v', 'rm', 'rmvb'];
const AUDIO_EXT = ['mp3', 'm4a', 'aac', 'wav', 'ogg', 'oga', 'opus', 'flac', 'wma', 'aiff', 'aif', 'amr', 'caf', 'ac3', 'm4b', 'weba', 'mka'];
const IMAGE_EXT = ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'heic', 'heif', 'avif', 'tif', 'tiff', 'ico', 'svg', 'jfif'];

export function extOf(name: string) {
  const i = name.lastIndexOf('.');
  return i >= 0 ? name.slice(i + 1).toLowerCase() : '';
}

export function baseName(name: string) {
  const i = name.lastIndexOf('.');
  return i > 0 ? name.slice(0, i) : name;
}

export function guessKind(file: File): Kind | null {
  const t = file.type;
  const ext = extOf(file.name);
  if (t.startsWith('image/') || IMAGE_EXT.includes(ext)) return 'image';
  if (t.startsWith('video/') || VIDEO_EXT.includes(ext)) return 'video';
  if (t.startsWith('audio/') || AUDIO_EXT.includes(ext)) return 'audio';
  return null;
}

let idCounter = 0;

export async function probe(file: File): Promise<MediaInfo> {
  const ext = extOf(file.name);
  const kind = guessKind(file) ?? 'video';
  const base: MediaInfo = {
    id: `f${Date.now()}_${idCounter++}`,
    file,
    kind,
    name: file.name,
    ext,
    size: file.size,
    hasVideo: kind === 'video',
    hasAudio: kind !== 'image',
    fastReadable: false,
  };

  if (kind === 'image') return probeImage(base);
  return probeAV(base);
}

async function probeImage(info: MediaInfo): Promise<MediaInfo> {
  try {
    const bmp = await decodeImage(info.file);
    info.width = bmp.width;
    info.height = bmp.height;
    // ภาพย่อ + ตรวจว่ามีพื้นโปร่งใสไหม
    const scale = Math.min(1, 160 / Math.max(bmp.width, bmp.height));
    const w = Math.max(1, Math.round(bmp.width * scale));
    const h = Math.max(1, Math.round(bmp.height * scale));
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(bmp, 0, 0, w, h);
    if (['png', 'webp', 'gif', 'avif', 'tif', 'tiff', 'ico', 'svg', 'heic', 'heif'].includes(info.ext)) {
      const data = ctx.getImageData(0, 0, w, h).data;
      for (let i = 3; i < data.length; i += 4) {
        if (data[i] < 250) {
          info.hasAlpha = true;
          break;
        }
      }
    }
    info.thumbUrl = await canvasToUrl(c);
    bmp.close?.();
    info.fastReadable = true;
  } catch (e) {
    info.error = 'err.cannotRead';
  }
  return info;
}

function canvasToUrl(c: HTMLCanvasElement): Promise<string | undefined> {
  return new Promise((res) => c.toBlob((b) => res(b ? URL.createObjectURL(b) : undefined), 'image/jpeg', 0.7));
}

async function probeAV(info: MediaInfo): Promise<MediaInfo> {
  const input = new Input({ source: new BlobSource(info.file), formats: ALL_FORMATS });
  try {
    if (!(await input.canRead())) {
      return probeWithElement(info);
    }
    const v = await input.getPrimaryVideoTrack();
    const a = await input.getPrimaryAudioTrack();
    info.hasVideo = !!v;
    info.hasAudio = !!a;
    if (!v && a) info.kind = 'audio';
    info.duration = await input.computeDuration();
    if (v) {
      info.width = v.displayWidth;
      info.height = v.displayHeight;
      info.videoCodec = v.codec;
      try {
        const stats = await v.computePacketStats(120);
        if (isFinite(stats.averagePacketRate)) info.fps = Math.round(stats.averagePacketRate * 100) / 100;
      } catch {
        /* ignore */
      }
      const canDecode = await v.canDecode();
      info.fastReadable = canDecode;
      if (canDecode) {
        try {
          const sink = new CanvasSink(v, { width: 320, fit: 'contain', poolSize: 1 });
          const first = await v.getFirstTimestamp();
          const t = Math.min((info.duration ?? 0) * 0.1, first + 1);
          const wc = await sink.getCanvas(Math.max(first, t));
          if (wc) {
            const c = wc.canvas as HTMLCanvasElement | OffscreenCanvas;
            if ('convertToBlob' in c) {
              const b = await c.convertToBlob({ type: 'image/jpeg', quality: 0.7 });
              info.thumbUrl = URL.createObjectURL(b);
            } else {
              info.thumbUrl = await canvasToUrl(c);
            }
          }
        } catch {
          /* ภาพย่อไม่สำคัญ */
        }
      }
    } else {
      info.fastReadable = a ? await a.canDecode() : false;
    }
    if (a) {
      info.audioCodec = a.codec;
      info.channels = a.numberOfChannels;
      info.sampleRate = a.sampleRate;
      try {
        info.audioBitrate = (await a.getBitrate()) ?? undefined;
      } catch {
        /* ignore */
      }
    }
    if (info.duration && info.duration > 0) {
      const totalBps = (info.size * 8) / info.duration;
      info.videoBitrate = v ? Math.max(0, totalBps - (a ? info.audioBitrate ?? 128_000 : 0)) : undefined;
      if (!v) info.audioBitrate = info.audioBitrate ?? totalBps;
    }
  } catch {
    return probeWithElement(info);
  } finally {
    input.dispose();
  }
  return info;
}

/** ไฟล์ที่ตัวแปลงเร็วอ่านไม่ได้ (เช่น AVI, FLV, WMV) ลองให้เบราว์เซอร์อ่านขนาดและความยาวแทน */
function probeWithElement(info: MediaInfo): Promise<MediaInfo> {
  info.fastReadable = false;
  return new Promise((resolve) => {
    const el = document.createElement(info.kind === 'audio' ? 'audio' : 'video');
    const url = URL.createObjectURL(info.file);
    const done = () => {
      URL.revokeObjectURL(url);
      el.removeAttribute('src');
      resolve(info);
    };
    const timer = setTimeout(done, 4000);
    el.preload = 'metadata';
    el.onloadedmetadata = () => {
      clearTimeout(timer);
      if (isFinite(el.duration)) info.duration = el.duration;
      if (el instanceof HTMLVideoElement && el.videoWidth) {
        info.width = el.videoWidth;
        info.height = el.videoHeight;
      } else if (info.kind === 'video') {
        info.hasVideo = info.kind === 'video';
      }
      if (info.duration) {
        const totalBps = (info.size * 8) / info.duration;
        if (info.kind === 'video') info.videoBitrate = Math.max(0, totalBps - 128_000);
        else info.audioBitrate = totalBps;
      }
      done();
    };
    el.onerror = () => {
      clearTimeout(timer);
      done();
    };
    el.src = url;
  });
}
