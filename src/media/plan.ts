import { AUDIO_FORMATS, type AudioFormat, type Custom, type ImageFormat, type MediaInfo, type Plan, type Preset, type VideoFormat } from './types';
import { estimateImageBytes, fitSize } from './image';

/** อัตราข้อมูลวิดีโอ H.264 ที่เหมาะกับแต่ละความละเอียด (บิตต่อวินาที, ที่ 30fps) */
const H264_BITRATE: [number, number][] = [
  [2160, 20_000_000],
  [1440, 12_000_000],
  [1080, 6_500_000],
  [720, 3_000_000],
  [540, 2_000_000],
  [480, 1_500_000],
  [360, 800_000],
  [240, 400_000],
];

const CODEC_FACTOR: Record<string, number> = { avc: 1, hevc: 0.6, vp9: 0.65, av1: 0.5, vp8: 1.1 };
const QUALITY_FACTOR: Record<string, number> = { 'very-high': 1.8, high: 1.3, medium: 1, low: 0.65, 'very-low': 0.4 };

export const EMAIL_LIMIT_MB = 20;

export const defaultCustom: Custom = {
  videoTarget: 'mp4',
  videoCodec: 'auto',
  resolution: 720,
  videoQuality: 'medium',
  videoBitrateMbps: null,
  targetSizeMB: null,
  fps: 0,
  removeAudio: false,
  audioBitrate: 0,
  trimStart: null,
  trimEnd: null,
  audioTarget: 'm4a',
  mono: false,
  imageTarget: 'jpg',
  imageQuality: 0.82,
  imageMaxSide: 2048,
  gifWidth: 480,
  gifFps: 12,
};

/** แปลงปุ่มสำเร็จรูปเป็นค่าตั้งละเอียด */
export function presetToCustom(p: Preset, prev: Custom = defaultCustom): Custom {
  const keepConvert = {
    videoTarget: prev.videoTarget,
    audioTarget: prev.audioTarget,
    imageTarget: prev.imageTarget,
  };
  switch (p) {
    case 'line':
      return { ...defaultCustom, videoTarget: 'mp4', resolution: 720, videoQuality: 'medium', audioTarget: 'm4a', audioBitrate: 128, imageTarget: 'keep', imageQuality: 0.82, imageMaxSide: 2048 };
    case 'social':
      return { ...defaultCustom, videoTarget: 'mp4', resolution: 1080, videoQuality: 'high', audioTarget: 'm4a', audioBitrate: 192, imageTarget: 'keep', imageQuality: 0.9, imageMaxSide: 2048 };
    case 'storage':
      return { ...defaultCustom, videoTarget: 'mp4', videoCodec: 'hevc', resolution: 0, videoQuality: 'medium', audioTarget: 'm4a', audioBitrate: 128, imageTarget: 'keep', imageQuality: 0.78, imageMaxSide: 0 };
    case 'email':
      return { ...defaultCustom, videoTarget: 'mp4', resolution: 720, videoQuality: 'medium', targetSizeMB: EMAIL_LIMIT_MB, audioTarget: 'mp3', audioBitrate: 128, imageTarget: 'jpg', imageQuality: 0.72, imageMaxSide: 1600 };
    case 'convert':
      return { ...defaultCustom, ...keepConvert, resolution: 0, videoQuality: 'copy', audioBitrate: 0, imageQuality: 0.92, imageMaxSide: 0 };
  }
}

function h264BitrateFor(shortSide: number) {
  for (const [res, br] of H264_BITRATE) if (shortSide >= res * 0.9) return br;
  return 300_000;
}

function even(n: number) {
  return Math.max(2, Math.round(n / 2) * 2);
}

function scaleToShortSide(w: number, h: number, target: number) {
  const short = Math.min(w, h);
  if (!target || short <= target) return { width: even(w), height: even(h), scaled: false };
  const s = target / short;
  return { width: even(w * s), height: even(h * s), scaled: true };
}

function pickResolutionForBitrate(bps: number) {
  if (bps >= 4_500_000) return 1080;
  if (bps >= 2_000_000) return 720;
  if (bps >= 1_000_000) return 480;
  if (bps >= 500_000) return 360;
  return 240;
}

export function codecPreference(target: VideoFormat, choice: Custom['videoCodec']): string[] {
  const allowed: Record<VideoFormat, string[]> = {
    mp4: ['avc', 'hevc', 'av1', 'vp9'],
    mov: ['avc', 'hevc', 'av1', 'vp9'],
    webm: ['vp9', 'av1', 'vp8'],
    mkv: ['avc', 'hevc', 'vp9', 'av1', 'vp8'],
    ts: ['avc', 'hevc'],
    avi: ['avc'],
  };
  const list = allowed[target];
  if (choice !== 'auto' && list.includes(choice)) return [choice, ...list.filter((c) => c !== choice)];
  return list;
}

function trimOf(info: MediaInfo, c: Custom) {
  const dur = info.duration ?? 0;
  if (c.trimStart == null && c.trimEnd == null) return undefined;
  const start = Math.max(0, c.trimStart ?? 0);
  const end = Math.min(dur || Infinity, c.trimEnd ?? dur);
  if (!(end > start)) return undefined;
  return { start, end };
}

function audioBitrateDefault(fmt: AudioFormat) {
  return fmt === 'opus' || fmt === 'ogg' ? 96 : 128;
}

export function makePlan(info: MediaInfo, c: Custom): Plan {
  if (info.kind === 'image') return planImage(info, c);
  if (info.kind === 'audio' || !info.hasVideo) return planAudio(info, c, c.audioTarget);
  if (c.videoTarget === 'gif') return planGif(info, c);
  if ((AUDIO_FORMATS as readonly string[]).includes(c.videoTarget)) return planAudio(info, c, c.videoTarget as AudioFormat);
  return planVideo(info, c);
}

function planVideo(info: MediaInfo, c: Custom): Plan {
  const target = c.videoTarget as VideoFormat;
  const warn: string[] = [];
  const trim = trimOf(info, c);
  const dur = trim ? trim.end - trim.start : info.duration ?? 0;
  const known = !!(info.width && info.height);
  const srcW = info.width ?? 1280;
  const srcH = info.height ?? 720;
  const codecs = codecPreference(target, c.videoCodec);
  const codecFactor = CODEC_FACTOR[codecs[0]] ?? 1;
  const audioBps = c.removeAudio || !info.hasAudio ? 0 : (c.audioBitrate || 128) * 1000;
  const fpsFactor = Math.max(0.6, Math.min(1.6, (c.fps || info.fps || 30) / 30) ** 0.6);
  const q = c.videoQuality === 'copy' ? 'high' : c.videoQuality;
  const sameFps = !c.fps || (info.fps != null && Math.abs(info.fps - c.fps) < 0.5);
  const removeAudio = c.removeAudio || !info.hasAudio;
  const copyFriendly = ['mp4', 'mov', 'm4v'].includes(info.ext);

  const copyPlan = (extraWarn: string[] = []): Plan => {
    let est = info.size;
    if (trim && info.duration) est = (info.size * (trim.end - trim.start)) / info.duration;
    if (c.removeAudio && info.duration) est -= ((info.audioBitrate ?? 128_000) * dur) / 8;
    return { kind: 'video', target, copy: true, codecs, removeAudio: c.removeAudio, trim, estimate: Math.max(est, 1000), warn: [...warn, ...extraWarn] };
  };

  let resolution = c.resolution;
  let videoBitrate: number | undefined;
  let sizeLocked = false;
  let a = audioBps;

  if (c.targetSizeMB) {
    const limit = c.targetSizeMB * 1_000_000;
    if (info.size <= limit && !trim && !c.removeAudio && target === 'mp4' && copyFriendly) {
      // ไฟล์เล็กกว่าที่กำหนดอยู่แล้ว ไม่ต้องบีบซ้ำ
      return copyPlan(['warn.alreadySmall']);
    }
    if (dur > 0) {
      // บีบให้ได้ขนาดที่ต้องการ: เผื่อไว้ 8% สำหรับส่วนหัวไฟล์
      const budget = (limit * 8 * 0.92) / dur;
      if (a && budget < 600_000) a = 64_000;
      videoBitrate = Math.max(120_000, budget - a);
      if (budget - a < 120_000) warn.push('warn.tooLongForSize');
      const auto = pickResolutionForBitrate(videoBitrate / codecFactor);
      resolution = resolution ? Math.min(resolution, auto) : auto;
      sizeLocked = true;
    }
  }

  const out = scaleToShortSide(srcW, srcH, resolution);

  if (!c.targetSizeMB && c.videoQuality === 'copy' && !c.videoBitrateMbps && (!out.scaled || !known) && sameFps && c.videoCodec === 'auto') {
    // เปลี่ยนสกุลเฉยๆ: พยายามไม่แปลงภาพใหม่ (เร็วมาก คุณภาพเท่าเดิม)
    return copyPlan();
  }

  if (c.videoBitrateMbps) videoBitrate = c.videoBitrateMbps * 1_000_000;
  else if (known || info.videoBitrate) {
    const table = h264BitrateFor(Math.min(out.width, out.height)) * codecFactor * QUALITY_FACTOR[q] * fpsFactor;
    videoBitrate = videoBitrate ? Math.min(videoBitrate, table) : table;
    // ไม่ให้ไฟล์ใหม่ใหญ่กว่าเดิมโดยไม่จำเป็น
    if (info.videoBitrate) {
      const ratio = codecs[0] === 'hevc' || codecs[0] === 'av1' ? 0.6 : out.scaled ? 1 : 0.85;
      const cap = Math.max(150_000, info.videoBitrate * ratio);
      if (videoBitrate > cap) {
        videoBitrate = cap;
        if (!out.scaled && c.videoQuality !== 'very-high' && sameFps && !trim) warn.push('warn.alreadySmall');
      }
    }
  }

  const estimate = dur > 0 ? (((videoBitrate ?? info.videoBitrate ?? 2_000_000) + (removeAudio ? 0 : a)) * dur) / 8 * 1.02 : NaN;

  return {
    kind: 'video',
    target,
    copy: false,
    width: known ? out.width : undefined,
    height: known ? out.height : undefined,
    maxShort: resolution || undefined,
    codecs,
    videoBitrate,
    sizeLocked,
    audioBitrate: removeAudio ? undefined : c.audioBitrate || c.targetSizeMB ? a : undefined,
    fps: c.fps || undefined,
    removeAudio,
    trim,
    estimate,
    warn,
  };
}

function planAudio(info: MediaInfo, c: Custom, target: AudioFormat): Plan {
  const trim = trimOf(info, c);
  const dur = trim ? trim.end - trim.start : info.duration ?? 0;
  const warn: string[] = [];
  let kbps = c.audioBitrate || audioBitrateDefault(target);
  if (c.targetSizeMB && dur) {
    kbps = Math.max(32, Math.min(kbps, Math.floor((c.targetSizeMB * 8000 * 0.95) / dur)));
    if (kbps <= 32) warn.push('warn.tooLongForSize');
  }
  const sameExt = info.ext === target || (target === 'm4a' && ['m4a', 'mp4'].includes(info.ext));
  const copy = sameExt && !c.audioBitrate && !c.mono && !c.targetSizeMB && info.kind === 'audio';
  let estimate: number;
  if (copy) estimate = trim && info.duration ? (info.size * dur) / info.duration : info.size;
  else if (target === 'wav') estimate = dur * (info.sampleRate ?? 48000) * (c.mono ? 1 : Math.min(2, info.channels ?? 2)) * 2;
  else if (target === 'flac') estimate = dur * (info.sampleRate ?? 48000) * (c.mono ? 1 : 2) * 2 * 0.6;
  else estimate = (kbps * 1000 * dur) / 8;
  return { kind: 'audio', target, bitrate: kbps * 1000, mono: c.mono, copy, trim, estimate, warn };
}

function planGif(info: MediaInfo, c: Custom): Plan {
  const trim = trimOf(info, c);
  const dur = trim ? trim.end - trim.start : info.duration ?? 0;
  const w = Math.min(c.gifWidth, info.width ?? c.gifWidth);
  const h = info.width && info.height ? Math.round((w * info.height) / info.width) : Math.round((w * 9) / 16);
  const warn: string[] = [];
  if (dur > 30) warn.push('warn.gifLong');
  return { kind: 'gif', width: w, fps: c.gifFps, trim, estimate: w * h * c.gifFps * dur * 0.35, warn };
}

function planImage(info: MediaInfo, c: Custom): Plan {
  let target: ImageFormat;
  if (c.imageTarget !== 'keep') target = c.imageTarget;
  else if (info.ext === 'png' || info.ext === 'webp' || info.ext === 'gif') target = info.ext;
  else if (info.hasAlpha) target = 'png';
  else target = 'jpg';
  const warn: string[] = [];
  if (target === 'jpg' && info.hasAlpha) warn.push('warn.alphaLost');
  if (info.ext === 'gif' && target !== 'gif') warn.push('warn.gifStill');
  const sz = fitSize(info.width ?? 1000, info.height ?? 1000, c.imageMaxSide);
  if (sz.limited) warn.push('warn.ipadImageLimit');
  return {
    kind: 'image',
    target,
    quality: c.imageQuality,
    width: sz.width,
    height: sz.height,
    estimate: estimateImageBytes(target, sz.width, sz.height, c.imageQuality),
    warn,
  };
}
