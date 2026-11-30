/**
 * ตัวแปลงสำรอง (FFmpeg) ใช้เมื่อตัวแปลงเร็วอ่านหรือเขียนไฟล์นั้นไม่ได้ เช่น AVI, FLV, WMV
 * ช้ากว่า แต่รองรับไฟล์ได้แทบทุกแบบ ไฟล์ตัวแปลงประมาณ 32 MB โหลดครั้งแรกครั้งเดียว
 */
import { FFmpeg, FFFSType } from '@ffmpeg/ffmpeg';
import coreURL from '@ffmpeg/core?url';
import wasmURL from '@ffmpeg/core/wasm?url';
import type { Job } from './convert';
import { CanceledError } from './convert';

let instance: FFmpeg | null = null;
let loading: Promise<FFmpeg> | null = null;

async function getFFmpeg(onLoading: () => void): Promise<FFmpeg> {
  if (instance) return instance;
  if (!loading) {
    onLoading();
    loading = (async () => {
      const ff = new FFmpeg();
      await ff.load({ coreURL, wasmURL });
      instance = ff;
      return ff;
    })();
    loading.catch(() => {
      loading = null;
    });
  }
  return loading;
}

function kill() {
  instance?.terminate();
  instance = null;
  loading = null;
}

function parseTime(line: string): number | null {
  const m = /time=\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(line);
  if (!m) return null;
  return +m[1] * 3600 + +m[2] * 60 + +m[3];
}

function videoArgs(job: Job, ext: string, out: string, inPath: string, forceTranscode = false): string[] {
  const p = job.plan;
  const args: string[] = [];
  const trim = 'trim' in p ? p.trim : undefined;
  if (trim) args.push('-ss', trim.start.toFixed(3), '-t', (trim.end - trim.start).toFixed(3));
  args.push('-i', inPath);

  if (p.kind === 'gif') {
    args.push(
      '-vf',
      `fps=${p.fps},scale=${p.width}:-1:flags=lanczos,split[s0][s1];[s0]palettegen=stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=4`,
      '-loop',
      '0',
      out,
    );
    return args;
  }

  if (p.kind === 'audio') {
    args.push('-vn', '-map', '0:a:0?');
    const codec: Record<string, string[]> = {
      mp3: ['-c:a', 'libmp3lame'],
      m4a: ['-c:a', 'aac'],
      aac: ['-c:a', 'aac'],
      ogg: ['-c:a', 'libvorbis'],
      opus: ['-c:a', 'libopus'],
      flac: ['-c:a', 'flac'],
      wav: ['-c:a', 'pcm_s16le'],
    };
    if (p.copy && !forceTranscode) args.push('-c:a', 'copy');
    else {
      args.push(...codec[ext]);
      if (!['wav', 'flac'].includes(ext)) args.push('-b:a', `${Math.round(p.bitrate / 1000)}k`);
      if (p.mono) args.push('-ac', '1');
    }
    args.push(out);
    return args;
  }

  if (p.kind !== 'video') return args;
  args.push('-map', '0:v:0');
  if (!p.removeAudio) args.push('-map', '0:a:0?');
  if (p.copy && !forceTranscode) {
    args.push('-c', 'copy');
  } else {
    if (ext === 'webm') {
      // VP8 เร็วที่สุดในตัวแปลงสำรอง
      args.push('-c:v', 'libvpx', '-deadline', 'realtime', '-cpu-used', '8');
    } else {
      args.push('-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p');
    }
    if (p.width && p.height) args.push('-vf', `scale=${p.width}:${p.height}`);
    else if (p.maxShort) {
      // ไม่รู้ขนาดเดิม: ย่อเฉพาะเมื่อใหญ่กว่าที่ต้องการ ไม่ขยายภาพ
      const r = p.maxShort;
      args.push('-vf', `scale='if(gt(iw,ih),-2,min(${r},iw))':'if(gt(iw,ih),min(${r},ih),-2)'`);
    }
    if (p.videoBitrate) {
      const b = Math.round(p.videoBitrate / 1000);
      args.push("-b:v", `${b}k`, '-maxrate', `${Math.round(b * 1.5)}k`, '-bufsize', `${b * 2}k`);
    } else {
      args.push('-crf', '23');
    }
    if (p.fps) args.push('-r', String(p.fps));
    if (!p.removeAudio) {
      const ab = `${Math.round((p.audioBitrate ?? 128_000) / 1000)}k`;
      if (ext === 'webm') args.push('-c:a', 'libopus', '-b:a', ab);
      else if (ext === 'avi') args.push('-c:a', 'libmp3lame', '-b:a', ab);
      else args.push('-c:a', 'aac', '-b:a', ab);
    }
  }
  if (p.removeAudio) args.push('-an');
  if (ext === 'mp4' || ext === 'mov') args.push('-movflags', '+faststart');
  args.push(out);
  return args;
}

export async function runFfmpeg(job: Job, ext: string): Promise<Blob> {
  const ff = await getFFmpeg(() => job.onProgress({ value: 0, stage: 'loading-engine' }));
  if (job.signal.aborted) throw new CanceledError();

  const total = (() => {
    const p = job.plan;
    const trim = 'trim' in p ? p.trim : undefined;
    return trim ? trim.end - trim.start : job.info.duration ?? 0;
  })();

  const onLog = ({ message }: { message: string }) => {
    const t = parseTime(message);
    if (t != null && total > 0) job.onProgress({ value: Math.min(0.99, t / total), stage: 'working' });
  };
  ff.on('log', onLog);
  const onAbort = () => kill();
  job.signal.addEventListener('abort', onAbort);

  const dir = '/in';
  const out = `out.${ext}`;
  let mounted = false;
  try {
    // อ่านไฟล์ตรงจากเครื่อง ไม่ต้องคัดลอกทั้งไฟล์เข้าหน่วยความจำ
    try {
      await ff.createDir(dir);
    } catch {
      /* มีอยู่แล้ว */
    }
    const safeName = `input.${job.info.ext || 'bin'}`;
    const file = new File([job.info.file], safeName, { type: job.info.file.type });
    await ff.mount(FFFSType.WORKERFS, { files: [file] }, dir);
    mounted = true;
    const inPath = `${dir}/${safeName}`;

    job.onProgress({ value: 0, stage: 'working' });
    let code = await ff.exec(videoArgs(job, ext, out, inPath));
    if (code !== 0 && 'copy' in job.plan && job.plan.copy) {
      // คัดลอกตรงไม่ได้ ลองแปลงใหม่ทั้งหมด
      code = await ff.exec(videoArgs(job, ext, out, inPath, true));
    }
    if (job.signal.aborted) throw new CanceledError();
    if (code !== 0) throw new Error(`ffmpeg exit ${code}`);
    job.onProgress({ value: 1, stage: 'finishing' });
    const data = (await ff.readFile(out)) as Uint8Array<ArrayBuffer>;
    await ff.deleteFile(out).catch(() => {});
    return new Blob([data]);
  } catch (e) {
    if (job.signal.aborted) throw new CanceledError();
    throw e;
  } finally {
    job.signal.removeEventListener('abort', onAbort);
    if (instance === ff) {
      ff.off('log', onLog);
      if (mounted) await ff.unmount(dir).catch(() => {});
    }
  }
}
