/**
 * ส่งออกวิดีโอ: ถอดรหัสทีละเฟรม วาดลงผืนภาพพร้อมข้อความ แล้วเข้ารหัสด้วยชิปของเครื่อง
 * เสียงทุกแหล่งผสมกันทีละช่วงสั้นๆ (ไม่กินหน่วยความจำแม้คลิปยาว)
 */
import {
  ALL_FORMATS,
  AudioBufferSink,
  AudioSample,
  AudioSampleSource,
  BlobSource,
  BufferTarget,
  CanvasSink,
  CanvasSource,
  Input,
  MovOutputFormat,
  Mp4OutputFormat,
  Output,
  Quality,
  StreamTarget,
  WebMOutputFormat,
  canEncodeAudio,
  getFirstEncodableAudioCodec,
  getFirstEncodableVideoCodec,
  type InputAudioTrack,
  type Target,
  type VideoCodec,
  type WrappedAudioBuffer,
  type WrappedCanvas,
} from 'mediabunny';
import { layout, outputSize, totalDuration, type Project } from './model';
import type { LoadedAsset } from './assets';
import { drawMedia, drawTexts, ensureFonts } from './render';
import { CanceledError } from '../../media/convert';

export type ExportOptions = {
  short: number;
  fps: number;
  format: 'mp4' | 'mov' | 'webm';
  quality: 'high' | 'medium' | 'low';
};

const SR = 48000;
const BITRATE_1080 = 8_000_000;

export function estimateExportBytes(p: Project, o: ExportOptions) {
  const { width, height } = outputSize(p.aspect, o.short);
  const q = { high: 1.4, medium: 1, low: 0.6 }[o.quality];
  const vb = BITRATE_1080 * ((width * height) / (1920 * 1080)) ** 0.75 * q * Math.max(0.7, (o.fps / 30) ** 0.6);
  return ((vb + 160_000) * totalDuration(p)) / 8;
}

/** อ่านเสียงจากไฟล์หนึ่งช่วง แล้วผสมเข้าไปในเสียงรวม */
class AudioReader {
  private iter: AsyncGenerator<WrappedAudioBuffer>;
  private bufs: { start: number; end: number; ch: Float32Array[]; sr: number }[] = [];
  private done = false;
  constructor(
    track: InputAudioTrack,
    private srcIn: number,
    private srcOut: number,
    private tlStart: number,
    private gain: number,
  ) {
    this.iter = new AudioBufferSink(track).buffers(srcIn, srcOut);
  }
  get tlEnd() {
    return this.tlStart + (this.srcOut - this.srcIn);
  }
  private async ensure(srcT: number) {
    while (!this.done && (!this.bufs.length || this.bufs[this.bufs.length - 1].end < srcT)) {
      const r = await this.iter.next();
      if (r.done) {
        this.done = true;
        break;
      }
      const b = r.value.buffer;
      const ch: Float32Array[] = [];
      for (let i = 0; i < b.numberOfChannels; i++) ch.push(b.getChannelData(i));
      this.bufs.push({ start: r.value.timestamp, end: r.value.timestamp + b.duration, ch, sr: b.sampleRate });
    }
  }
  async mix(L: Float32Array, R: Float32Array, chunkStart: number) {
    const n = L.length;
    const chunkEnd = chunkStart + n / SR;
    const a = Math.max(chunkStart, this.tlStart);
    const z = Math.min(chunkEnd, this.tlEnd);
    if (z <= a) return;
    await this.ensure(this.srcIn + (z - this.tlStart));
    const s0 = this.srcIn + (a - this.tlStart);
    while (this.bufs.length > 1 && this.bufs[0].end < s0) this.bufs.shift();
    let bi = 0;
    const i0 = Math.max(0, Math.floor((a - chunkStart) * SR));
    const i1 = Math.min(n, Math.ceil((z - chunkStart) * SR));
    for (let i = i0; i < i1; i++) {
      const s = this.srcIn + (chunkStart + i / SR - this.tlStart);
      while (bi < this.bufs.length - 1 && this.bufs[bi].end <= s) bi++;
      const b = this.bufs[bi];
      if (!b || s < b.start || s >= b.end) continue;
      const pos = (s - b.start) * b.sr;
      const k = Math.floor(pos);
      const f = pos - k;
      const c0 = b.ch[0];
      const c1 = b.ch[1] ?? c0;
      const k1 = Math.min(k + 1, c0.length - 1);
      L[i] += (c0[k] + (c0[k1] - c0[k]) * f) * this.gain;
      R[i] += (c1[k] + (c1[k1] - c1[k]) * f) * this.gain;
    }
  }
}

async function makeTarget(): Promise<{ target: Target; streaming: boolean; finish: () => Promise<Blob>; abort: () => Promise<void> }> {
  const canStream =
    typeof navigator.storage?.getDirectory === 'function' && typeof FileSystemFileHandle !== 'undefined' && 'createWritable' in FileSystemFileHandle.prototype;
  if (canStream) {
    try {
      const dir = await navigator.storage.getDirectory();
      const name = `out-${Date.now()}`;
      const handle = await dir.getFileHandle(name, { create: true });
      const writable = await handle.createWritable();
      return {
        target: new StreamTarget(writable as unknown as WritableStream, { chunked: true }),
        streaming: true,
        finish: async () => handle.getFile(),
        abort: async () => {
          await writable.abort().catch(() => {});
          await dir.removeEntry(name).catch(() => {});
        },
      };
    } catch {
      /* ใช้หน่วยความจำแทน */
    }
  }
  const target = new BufferTarget();
  return { target, streaming: false, finish: async () => new Blob([target.buffer!]), abort: async () => {} };
}

export async function exportProject(
  p: Project,
  assets: Map<string, LoadedAsset>,
  o: ExportOptions,
  onProgress: (v: number) => void,
  signal: AbortSignal,
): Promise<File> {
  await ensureFonts();
  const total = totalDuration(p);
  if (total <= 0) throw new Error('empty');
  const { width: W, height: H } = outputSize(p.aspect, o.short);
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;

  const q = { high: 1.4, medium: 1, low: 0.6 }[o.quality];
  const bitrate = BITRATE_1080 * ((W * H) / (1920 * 1080)) ** 0.75 * q * Math.max(0.7, (o.fps / 30) ** 0.6);
  const videoCodecs: VideoCodec[] = o.format === 'webm' ? ['vp9', 'vp8', 'av1'] : ['avc', 'hevc'];
  const vcodec = await getFirstEncodableVideoCodec(videoCodecs, { width: W, height: H });
  if (!vcodec) throw new Error('no-video-encoder');

  let acodec: 'aac' | 'opus' | null = null;
  if (o.format === 'webm') acodec = (await getFirstEncodableAudioCodec(['opus'])) as 'opus' | null;
  else {
    if (!(await canEncodeAudio('aac'))) {
      const { registerAacEncoder } = await import('@mediabunny/aac-encoder');
      registerAacEncoder();
    }
    acodec = 'aac';
  }

  const sink = await makeTarget();
  const format =
    o.format === 'webm'
      ? new WebMOutputFormat()
      : o.format === 'mov'
        ? new MovOutputFormat({ fastStart: sink.streaming ? false : 'in-memory' })
        : new Mp4OutputFormat({ fastStart: sink.streaming ? false : 'in-memory' });
  const output = new Output({ format, target: sink.target });
  const videoSource = new CanvasSource(canvas, { codec: vcodec, quality: new Quality({ bitrate: Math.round(bitrate) }), keyFrameInterval: 2 });
  output.addVideoTrack(videoSource, { frameRate: o.fps });
  const audioSource = acodec ? new AudioSampleSource({ codec: acodec, quality: new Quality({ bitrate: 160_000 }) }) : null;
  if (audioSource) output.addAudioTrack(audioSource);

  const inputs = new Map<string, Input>();
  const getInput = (id: string) => {
    let inp = inputs.get(id);
    if (!inp) {
      inp = new Input({ source: new BlobSource(assets.get(id)!.file), formats: ALL_FORMATS });
      inputs.set(id, inp);
    }
    return inp;
  };

  try {
    await output.start();

    // ---------- เตรียมแหล่งเสียง ----------
    const readers: AudioReader[] = [];
    const items = layout(p);
    for (const it of items) {
      const a = assets.get(it.clip.assetId);
      if (!a || a.meta.kind !== 'video' || it.clip.muted || it.clip.volume <= 0 || !a.meta.hasAudio) continue;
      const track = await getInput(a.meta.id).getPrimaryAudioTrack();
      if (track && (await track.canDecode())) readers.push(new AudioReader(track, it.clip.in, it.clip.out, it.start, it.clip.volume));
    }
    for (const ac of p.audio) {
      const a = assets.get(ac.assetId);
      if (!a || ac.volume <= 0 || ac.start >= total) continue;
      const track = await getInput(a.meta.id).getPrimaryAudioTrack();
      const out = Math.min(ac.out, ac.in + (total - ac.start));
      if (track && (await track.canDecode())) readers.push(new AudioReader(track, ac.in, out, ac.start, ac.volume));
    }
    let audioCursor = 0;
    const CHUNK = 0.5;
    const pumpAudio = async (upTo: number) => {
      if (!audioSource) return;
      while (audioCursor < Math.min(upTo, total) - 1e-6) {
        const len = Math.min(CHUNK, total - audioCursor);
        const n = Math.max(1, Math.round(len * SR));
        const L = new Float32Array(n);
        const R = new Float32Array(n);
        for (const r of readers) await r.mix(L, R, audioCursor);
        for (let i = 0; i < n; i++) {
          // กันเสียงแตกเมื่อหลายเสียงดังรวมกัน
          L[i] = Math.max(-1, Math.min(1, L[i]));
          R[i] = Math.max(-1, Math.min(1, R[i]));
        }
        const data = new Float32Array(n * 2);
        data.set(L, 0);
        data.set(R, n);
        const sample = new AudioSample({ data, format: 'f32-planar', numberOfChannels: 2, sampleRate: SR, timestamp: audioCursor });
        await audioSource.add(sample);
        sample.close();
        audioCursor += n / SR;
      }
    };

    // ---------- วาดและเข้ารหัสภาพทีละเฟรม ----------
    const dt = 1 / o.fps;
    const totalFrames = Math.max(1, Math.round(total * o.fps));
    let frame = 0;
    let lastYield = performance.now();

    for (const it of items) {
      const asset = assets.get(it.clip.assetId);
      if (!asset) continue;
      const first = Math.round(it.start * o.fps);
      const last = Math.min(totalFrames, Math.round(it.end * o.fps));
      if (last <= first) continue;
      const times: number[] = [];
      for (let f = first; f < last; f++) times.push(f * dt);

      const emit = async (tl: number, src: CanvasImageSource | null, sw: number, sh: number) => {
        if (signal.aborted) throw new CanceledError();
        drawMedia(ctx, W, H, src, sw, sh, it.clip.fit);
        drawTexts(ctx, W, H, p.texts, tl);
        await pumpAudio(tl + dt);
        await videoSource.add(tl, dt);
        frame++;
        onProgress(frame / totalFrames);
        if (performance.now() - lastYield > 100) {
          await new Promise((r) => setTimeout(r, 0));
          lastYield = performance.now();
        }
      };

      if (asset.meta.kind === 'image' && asset.image) {
        for (const tl of times) await emit(tl, asset.image, asset.image.width, asset.image.height);
        continue;
      }
      const track = await getInput(asset.meta.id).getPrimaryVideoTrack();
      if (!track) {
        for (const tl of times) await emit(tl, null, 0, 0);
        continue;
      }
      const sw = track.displayWidth;
      const sh = track.displayHeight;
      const scale = it.clip.fit === 'cover' ? Math.max(W / sw, H / sh) : Math.min(W / sw, H / sh);
      const vsink = new CanvasSink(track, { width: Math.max(2, Math.round(sw * Math.min(1, scale))), fit: 'fill', poolSize: 2 });
      const srcTimes = times.map((tl) => Math.min(it.clip.out - 0.001, it.clip.in + (tl - it.start)));
      let i = 0;
      let lastCanvas: WrappedCanvas | null = null;
      for await (const wc of vsink.canvasesAtTimestamps(srcTimes)) {
        if (wc) lastCanvas = wc;
        const c = (wc ?? lastCanvas)?.canvas ?? null;
        await emit(times[i], c, sw, sh);
        i++;
      }
      for (; i < times.length; i++) await emit(times[i], lastCanvas?.canvas ?? null, sw, sh);
    }

    await pumpAudio(total);
    videoSource.close();
    audioSource?.close();
    await output.finalize();
    const blob = await sink.finish();
    const ext = o.format;
    const type = ext === 'webm' ? 'video/webm' : ext === 'mov' ? 'video/quicktime' : 'video/mp4';
    const safe = p.name.replace(/[\\/:*?"<>|]+/g, '_').trim() || 'video';
    return new File([blob], `${safe}.${ext}`, { type });
  } catch (e) {
    await output.cancel().catch(() => {});
    await sink.abort();
    if (signal.aborted) throw new CanceledError();
    throw e;
  } finally {
    for (const inp of inputs.values()) inp.dispose();
    canvas.width = canvas.height = 0;
  }
}
