import {
  ALL_FORMATS,
  AdtsOutputFormat,
  BlobSource,
  BufferTarget,
  CanvasSink,
  Conversion,
  ConversionCanceledError,
  FlacOutputFormat,
  Input,
  MkvOutputFormat,
  MovOutputFormat,
  Mp3OutputFormat,
  Mp4OutputFormat,
  MpegTsOutputFormat,
  OggOutputFormat,
  Output,
  Quality,
  StreamTarget,
  WavOutputFormat,
  WebMOutputFormat,
  canEncodeAudio,
  getFirstEncodableVideoCodec,
  type ConversionAudioOptions,
  type OutputFormat,
  type Target,
  type VideoCodec,
} from 'mediabunny';
import type { MediaInfo, Plan, Progress, Result } from './types';
import { baseName } from './probe';
import { encodeImage, imageMime } from './image';

export class CanceledError extends Error {
  constructor() {
    super('canceled');
  }
}

/** เหตุผลที่ตัวแปลงเร็วทำไม่ได้ ต้องใช้ตัวแปลงสำรอง */
class NeedFallback extends Error {}

let mp3Ready: Promise<void> | null = null;
function ensureMp3() {
  mp3Ready ??= (async () => {
    if (!(await canEncodeAudio('mp3'))) {
      const { registerMp3Encoder } = await import('@mediabunny/mp3-encoder');
      registerMp3Encoder();
    }
  })();
  return mp3Ready;
}

/** Safari/Chrome บางรุ่นสร้างเสียง AAC เองไม่ได้ ใช้ตัวเข้ารหัสเสริม (โหลดเมื่อจำเป็น) */
let aacReady: Promise<void> | null = null;
export function ensureAac() {
  aacReady ??= (async () => {
    if (!(await canEncodeAudio('aac'))) {
      const { registerAacEncoder } = await import('@mediabunny/aac-encoder');
      registerAacEncoder();
    }
  })();
  return aacReady;
}

/** สกุลไฟล์ที่ควรใช้เสียง AAC เพื่อให้เปิดได้ทุกเครื่อง (รวม iPhone และ LINE) */
const AAC_CONTAINERS = ['mp4', 'mov', 'm4a', 'aac', 'ts'];

const MIME_BY_EXT: Record<string, string> = {
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  mkv: 'video/x-matroska',
  ts: 'video/mp2t',
  avi: 'video/x-msvideo',
  gif: 'image/gif',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  wav: 'audio/wav',
  aac: 'audio/aac',
  ogg: 'audio/ogg',
  opus: 'audio/ogg',
  flac: 'audio/flac',
};

function outputFormatFor(ext: string): OutputFormat | null {
  switch (ext) {
    case 'mp4':
      return new Mp4OutputFormat({ fastStart: 'in-memory' });
    case 'm4a':
      return new Mp4OutputFormat({ fastStart: 'in-memory' });
    case 'mov':
      return new MovOutputFormat({ fastStart: 'in-memory' });
    case 'webm':
      return new WebMOutputFormat();
    case 'mkv':
      return new MkvOutputFormat();
    case 'ts':
      return new MpegTsOutputFormat();
    case 'mp3':
      return new Mp3OutputFormat();
    case 'wav':
      return new WavOutputFormat();
    case 'aac':
      return new AdtsOutputFormat();
    case 'ogg':
    case 'opus':
      return new OggOutputFormat();
    case 'flac':
      return new FlacOutputFormat();
    default:
      return null;
  }
}

/**
 * ที่เก็บผลลัพธ์: ถ้าเครื่องรองรับจะเขียนลงพื้นที่เก็บของเว็บโดยตรง (ไม่กินหน่วยความจำ)
 * ไม่งั้นเก็บไว้ในหน่วยความจำ
 */
export async function makeSink(fastStart: boolean): Promise<{ target: Target; finish: () => Promise<Blob>; abort: () => Promise<void> }> {
  const canStream =
    !fastStart &&
    typeof navigator.storage?.getDirectory === 'function' &&
    typeof FileSystemFileHandle !== 'undefined' &&
    'createWritable' in FileSystemFileHandle.prototype;
  if (canStream) {
    try {
      const dir = await navigator.storage.getDirectory();
      const name = `out-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const handle = await dir.getFileHandle(name, { create: true });
      const writable = await handle.createWritable();
      return {
        target: new StreamTarget(writable as unknown as WritableStream, { chunked: true }),
        finish: async () => handle.getFile(),
        abort: async () => {
          try {
            await writable.abort();
          } catch {
            /* ignore */
          }
          await dir.removeEntry(name).catch(() => {});
        },
      };
    } catch {
      /* ใช้หน่วยความจำแทน */
    }
  }
  const target = new BufferTarget();
  return {
    target,
    finish: async () => new Blob([target.buffer!]),
    abort: async () => {},
  };
}

/** ลบไฟล์ชั่วคราวที่ค้างจากครั้งก่อน */
export async function cleanupTemp() {
  try {
    const dir = await navigator.storage.getDirectory();
    for await (const name of dir.keys() as AsyncIterable<string>) {
      if (name.startsWith('out-')) await dir.removeEntry(name).catch(() => {});
    }
  } catch {
    /* ignore */
  }
}

export type Job = {
  info: MediaInfo;
  plan: Plan;
  onProgress: (p: Progress) => void;
  signal: AbortSignal;
};

export async function runJob(job: Job): Promise<Result> {
  const { info, plan } = job;
  if (job.signal.aborted) throw new CanceledError();
  let blob: Blob;
  let ext: string;
  let engine: Result['engine'] = 'fast';

  if (plan.kind === 'image') {
    job.onProgress({ value: 0.2, stage: 'working' });
    blob = await encodeImage(info.file, plan.target, plan.quality, plan.width, plan.height);
    blob = new Blob([blob], { type: imageMime(plan.target) });
    ext = plan.target;
    engine = 'image';
    job.onProgress({ value: 1, stage: 'finishing' });
  } else if (plan.kind === 'gif') {
    ext = 'gif';
    if (info.fastReadable) {
      try {
        blob = await runGif(job, plan);
      } catch (e) {
        if (e instanceof CanceledError) throw e;
        engine = 'compat';
        blob = await (await import('./ffmpeg')).runFfmpeg(job, ext);
      }
    } else {
      engine = 'compat';
      blob = await (await import('./ffmpeg')).runFfmpeg(job, ext);
    }
  } else {
    ext = plan.target;
    try {
      if (!info.fastReadable || ext === 'avi') throw new NeedFallback();
      blob = await runMediabunny(job);
    } catch (e) {
      if (e instanceof CanceledError || job.signal.aborted) throw new CanceledError();
      console.warn('fast engine failed, fallback', e);
      engine = 'compat';
      blob = await (await import('./ffmpeg')).runFfmpeg(job, ext);
    }
  }

  const type = blob.type || MIME_BY_EXT[ext] || 'application/octet-stream';
  const name = `${baseName(info.name)}-ms.${ext === 'jpg' ? 'jpg' : ext}`;
  const file = new File([blob], name, { type });
  return { blob: file, name, engine, biggerThanOriginal: file.size >= info.size };
}

async function runMediabunny(job: Job): Promise<Blob> {
  const { info, plan, signal } = job;
  if (plan.kind !== 'video' && plan.kind !== 'audio') throw new Error('bad plan');
  const ext = plan.target;
  const format = outputFormatFor(ext);
  if (!format) throw new NeedFallback();
  if (ext === 'mp3') await ensureMp3();

  const input = new Input({ source: new BlobSource(info.file), formats: ALL_FORMATS });
  const fastStart = ext === 'mp4' || ext === 'mov' || ext === 'm4a';
  const sink = await makeSink(fastStart);
  const output = new Output({ format, target: sink.target });

  let conversion: Conversion | null = null;
  const onAbort = () => conversion?.cancel();
  signal.addEventListener('abort', onAbort);
  try {
    if (plan.kind === 'video') {
      let codec: VideoCodec | null = null;
      let bitrate = plan.videoBitrate;
      if (!plan.copy) {
        codec = await getFirstEncodableVideoCodec(plan.codecs as VideoCodec[], {
          width: plan.width,
          height: plan.height,
        });
        if (!codec) throw new NeedFallback();
        // ถ้าได้ตัวเข้ารหัสคนละแบบกับที่ตั้งใจ ปรับอัตราข้อมูลให้คุณภาพใกล้เคียงเดิม
        const factor: Record<string, number> = { avc: 1, hevc: 0.6, vp9: 0.65, av1: 0.5, vp8: 1.1 };
        if (bitrate && codec !== plan.codecs[0] && !plan.sizeLocked) {
          const wanted = factor[plan.codecs[0]] ?? 1;
          const got = factor[codec] ?? 1;
          bitrate = bitrate * (got / wanted);
        }
      }
      conversion = await Conversion.init({
        input,
        output,
        tracks: 'primary',
        trim: plan.trim,
        video: plan.copy
          ? {}
          : {
              width: plan.width,
              height: plan.height,
              fit: 'fill',
              codec: codec!,
              quality: bitrate ? new Quality({ bitrate: Math.round(bitrate) }) : new Quality('medium'),
              frameRate: plan.fps,
              forceTranscode: true,
            },
        audio: await videoAudioOptions(info, plan, ext),
      });
    } else {
      const codecFor: Record<string, string | undefined> = {
        mp3: 'mp3',
        m4a: 'aac',
        aac: 'aac',
        ogg: 'opus',
        opus: 'opus',
        flac: 'flac',
        wav: 'pcm-s16',
      };
      if (!plan.copy && codecFor[ext] === 'aac') await ensureAac();
      conversion = await Conversion.init({
        input,
        output,
        tracks: 'primary',
        trim: plan.trim,
        video: { discard: true },
        audio: plan.copy
          ? {}
          : {
              codec: codecFor[ext] as never,
              quality: ext === 'wav' || ext === 'flac' ? undefined : new Quality({ bitrate: Math.round(plan.bitrate) }),
              numberOfChannels: plan.mono ? 1 : undefined,
              forceTranscode: true,
            },
      });
    }

    if (!conversion.isValid) {
      console.warn('discarded', conversion.discardedTracks);
      throw new NeedFallback();
    }
    // ต้องมีแทร็กหลักครบ ไม่งั้นผลลัพธ์จะขาดภาพหรือเสียง
    const usedVideo = conversion.utilizedTracks.some((t) => t.isVideoTrack());
    const usedAudio = conversion.utilizedTracks.some((t) => t.isAudioTrack());
    if (plan.kind === 'video' && info.hasVideo && !usedVideo) throw new NeedFallback();
    if (info.hasAudio && !usedAudio && !(plan.kind === 'video' && plan.removeAudio)) throw new NeedFallback();

    conversion.onProgress = (p) => job.onProgress({ value: p, stage: 'working' });
    job.onProgress({ value: 0, stage: 'working' });
    await conversion.execute();
    job.onProgress({ value: 1, stage: 'finishing' });
    return await sink.finish();
  } catch (e) {
    await sink.abort();
    if (e instanceof ConversionCanceledError || signal.aborted) throw new CanceledError();
    throw e;
  } finally {
    signal.removeEventListener('abort', onAbort);
    input.dispose();
  }
}

/** เสียงในวิดีโอ: คัดลอกของเดิมถ้าทำได้ (เร็วและคุณภาพเท่าเดิม) แปลงใหม่เมื่อจำเป็นเท่านั้น */
async function videoAudioOptions(info: MediaInfo, plan: Extract<Plan, { kind: 'video' }>, ext: string): Promise<ConversionAudioOptions> {
  if (plan.removeAudio) return { discard: true };
  const wantAac = AAC_CONTAINERS.includes(ext);
  const src = info.audioCodec ?? '';
  const friendly = wantAac ? src === 'aac' || src === 'mp3' : ext === 'webm' ? src === 'opus' || src === 'vorbis' : true;
  const want = plan.audioBitrate;
  const tooBig = !!want && (!info.audioBitrate || info.audioBitrate > want * 1.25);
  if (friendly && !tooBig) return {};
  if (wantAac) await ensureAac();
  return {
    codec: wantAac ? 'aac' : ext === 'webm' ? 'opus' : undefined,
    quality: new Quality({ bitrate: Math.round(want ?? 128_000) }),
    forceTranscode: true,
  };
}

async function runGif(job: Job, plan: Extract<Plan, { kind: 'gif' }>): Promise<Blob> {
  const { GIFEncoder, quantize, applyPalette } = await import('gifenc');
  const input = new Input({ source: new BlobSource(job.info.file), formats: ALL_FORMATS });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new NeedFallback();
    const sink = new CanvasSink(track, { width: plan.width, fit: 'contain', poolSize: 2 });
    const first = await track.getFirstTimestamp();
    const start = plan.trim?.start ?? first;
    const end = plan.trim?.end ?? (await input.computeDuration());
    const step = 1 / plan.fps;
    const stamps: number[] = [];
    for (let t = start; t < end; t += step) stamps.push(t);
    const gif = GIFEncoder();
    const delay = Math.round(1000 / plan.fps);
    let i = 0;
    let lastYield = performance.now();
    for await (const wc of sink.canvasesAtTimestamps(stamps)) {
      if (job.signal.aborted) throw new CanceledError();
      i++;
      if (!wc) continue;
      const c = wc.canvas;
      const ctx = (c as HTMLCanvasElement).getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D;
      const { data } = ctx.getImageData(0, 0, c.width, c.height);
      const palette = quantize(data, 256);
      const index = applyPalette(data, palette);
      gif.writeFrame(index, c.width, c.height, { palette, delay });
      job.onProgress({ value: i / stamps.length, stage: 'working' });
      if (performance.now() - lastYield > 50) {
        await new Promise((r) => setTimeout(r, 0)); // ให้หน้าจอไม่ค้าง
        lastYield = performance.now();
      }
    }
    gif.finish();
    return new Blob([gif.bytes()], { type: 'image/gif' });
  } finally {
    input.dispose();
  }
}
