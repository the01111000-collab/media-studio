import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ALL_FORMATS, BlobSource, Conversion, Input, Mp4OutputFormat, Output, Quality, getFirstEncodableVideoCodec } from 'mediabunny';
import { useSettings } from '../../settings';
import { useToast, useToolbar } from '../../App';
import { Icon } from '../../components/Icon';
import { decodeImage, encodeCanvas, MAX_CANVAS_PIXELS } from '../../media/image';
import { probe, baseName } from '../../media/probe';
import { formatBytes, formatDuration, shareFiles, download, keepAwake } from '../../media/save';
import { makeSink, ensureAac } from '../../media/convert';
import { handoffImage } from '../../handoff';
import { inpaint, diffuseFill } from '../../ai/inpaint';
import type { ImageFormat, MediaInfo } from '../../media/types';
import type { DictKey } from '../../i18n';

export function WatermarkTool() {
  const { t } = useSettings();
  const toast = useToast();
  const [image, setImage] = useState<File | null>(null);
  const [video, setVideo] = useState<MediaInfo | null>(null);
  const [loading, setLoading] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const open = async (f: File) => {
    setLoading(true);
    try {
      const info = await probe(f);
      if (info.error) {
        toast(t('err.cannotRead'));
        return;
      }
      if (info.kind === 'image') {
        setVideo(null);
        setImage(f);
      } else if (info.kind === 'video' && info.hasVideo) {
        setImage(null);
        setVideo(info);
      } else toast(t('wm.unsupported'));
    } finally {
      setLoading(false);
    }
  };

  const picker = (
    <input ref={input} type="file" accept="image/*,video/*,.heic,.heif,.mov,.mkv" className="sr-only" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) open(f); }} />
  );

  if (image) return <ImageWatermark key={image.name + image.size} file={image} onOther={() => input.current?.click()} picker={picker} />;
  if (video) return <VideoWatermark key={video.id} info={video} onOther={() => input.current?.click()} picker={picker} />;

  return (
    <div className="pe-empty">
      {picker}
      <button className="drop" onClick={() => input.current?.click()} disabled={loading}>
        <span className="big-ico">
          <Icon name="eraser" size={38} />
        </span>
        <h3>{loading ? t('compress.reading') : t('wm.pick')}</h3>
        <p>{t('wm.pick.sub')}</p>
      </button>
      <div className="tip">
        <Icon name="info" />
        <div>{t('wm.rights')}</div>
      </div>
    </div>
  );
}

// =============================== รูปภาพ ===============================

function ImageWatermark({ file, onOther, picker }: { file: File; onOther: () => void; picker: React.ReactNode }) {
  const { t, mode, lang } = useSettings();
  const toast = useToast();
  const setToolbar = useToolbar();
  const work = useRef<HTMLCanvasElement | null>(null);
  const mask = useRef<HTMLCanvasElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const undoStack = useRef<ImageBitmap[]>([]);
  const [ver, setVer] = useState(0);
  const [tool, setTool] = useState<'brush' | 'erase'>('brush');
  const [size, setSize] = useState(40);
  const [busy, setBusy] = useState<{ label: string; got?: number; total?: number } | null>(null);
  const [hasMask, setHasMask] = useState(false);
  const [save, setSave] = useState(false);
  const painting = useRef<{ x: number; y: number } | null>(null);
  const bump = () => setVer((n) => n + 1);

  useEffect(() => {
    (async () => {
      const bmp = await decodeImage(file);
      let w = bmp.width;
      let h = bmp.height;
      if (w * h > MAX_CANVAS_PIXELS) {
        const k = Math.sqrt(MAX_CANVAS_PIXELS / (w * h)) * 0.999;
        w = Math.round(w * k);
        h = Math.round(h * k);
      }
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      c.getContext('2d')!.drawImage(bmp, 0, 0, w, h);
      bmp.close();
      const m = document.createElement('canvas');
      m.width = w;
      m.height = h;
      work.current = c;
      mask.current = m;
      bump();
    })();
  }, [file]);

  // แสดงผล: ภาพ + ส่วนที่ระบาย (สีแดงโปร่ง)
  useEffect(() => {
    const c = canvasRef.current;
    const w = work.current;
    const m = mask.current;
    if (!c || !w || !m) return;
    const k = Math.min(1, 1600 / Math.max(w.width, w.height));
    c.width = Math.round(w.width * k);
    c.height = Math.round(w.height * k);
    const ctx = c.getContext('2d')!;
    ctx.drawImage(w, 0, 0, c.width, c.height);
    const tint = document.createElement('canvas');
    tint.width = c.width;
    tint.height = c.height;
    const tctx = tint.getContext('2d')!;
    tctx.drawImage(m, 0, 0, c.width, c.height);
    tctx.globalCompositeOperation = 'source-in';
    tctx.fillStyle = 'rgba(255,40,40,0.55)';
    tctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(tint, 0, 0);
    layout();
  }, [ver]);

  const layout = useCallback(() => {
    const stage = stageRef.current;
    const c = canvasRef.current;
    if (!stage || !c || !c.width) return;
    const k = Math.min((stage.clientWidth - 32) / c.width, (stage.clientHeight - 32) / c.height);
    c.style.width = `${Math.floor(c.width * k)}px`;
    c.style.height = `${Math.floor(c.height * k)}px`;
  }, []);
  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const ro = new ResizeObserver(layout);
    ro.observe(stage);
    return () => ro.disconnect();
  }, [layout]);

  const toWork = (e: React.PointerEvent) => {
    const c = canvasRef.current!;
    const r = c.getBoundingClientRect();
    const w = work.current!;
    return { x: ((e.clientX - r.left) / r.width) * w.width, y: ((e.clientY - r.top) / r.height) * w.height, k: w.width / r.width };
  };
  const paint = (p: { x: number; y: number; k: number }, from?: { x: number; y: number }) => {
    const ctx = mask.current!.getContext('2d')!;
    ctx.globalCompositeOperation = tool === 'brush' ? 'source-over' : 'destination-out';
    ctx.fillStyle = ctx.strokeStyle = '#fff';
    ctx.lineCap = 'round';
    ctx.lineWidth = size * p.k;
    ctx.beginPath();
    if (from) {
      ctx.moveTo(from.x, from.y);
      ctx.lineTo(p.x, p.y);
      ctx.stroke();
    } else {
      ctx.arc(p.x, p.y, (size * p.k) / 2, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalCompositeOperation = 'source-over';
    if (tool === 'brush') setHasMask(true);
    bump();
  };

  const clearMask = () => {
    const m = mask.current;
    if (!m) return;
    m.getContext('2d')!.clearRect(0, 0, m.width, m.height);
    setHasMask(false);
    bump();
  };

  const remove = async (basic = false) => {
    const w = work.current;
    const m = mask.current;
    if (!w || !m) return;
    undoStack.current.push(await createImageBitmap(w));
    if (undoStack.current.length > 8) undoStack.current.shift()?.close();
    setBusy({ label: t('ai.preparing') });
    try {
      const used = await inpaint(w, m, (got, total) => setBusy({ label: t('ai.downloading'), got, total }), basic);
      if (used === 'basic' && !basic) toast(t('wm.usedBasic'));
      clearMask();
    } catch (e) {
      console.error(e);
      toast(t('ai.failed'));
    } finally {
      setBusy(null);
    }
  };

  const undo = useCallback(() => {
    const b = undoStack.current.pop();
    const w = work.current;
    if (!b || !w) return;
    w.getContext('2d')!.drawImage(b, 0, 0, w.width, w.height);
    b.close();
    bump();
  }, []);

  useEffect(() => {
    setToolbar({ canUndo: undoStack.current.length > 0, onUndo: undo, exportLabel: t('pe.save'), onExport: () => setSave(true), exportDisabled: !work.current });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [setToolbar, ver, t]);
  useEffect(() => () => setToolbar(null), [setToolbar]);

  return (
    <div className={`ve pe ${mode}`}>
      {picker}
      <div className="ve-stage" ref={stageRef}>
        <canvas
          ref={canvasRef}
          className="ve-canvas wm-canvas"
          onPointerDown={(e) => {
            if (busy || !work.current) return;
            const p = toWork(e);
            painting.current = p;
            paint(p);
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            if (!painting.current) return;
            const p = toWork(e);
            paint(p, painting.current);
            painting.current = p;
          }}
          onPointerUp={() => (painting.current = null)}
          onPointerCancel={() => (painting.current = null)}
        />
      </div>
      <div className="ve-bottom">
        <div className="ve-text-editor pe-panel">
          {mode === 'beginner' && <p className="ve-help">{t('wm.help.image')}</p>}
          <div className="ve-actions">
            <button className="ve-act" aria-pressed={tool === 'brush'} onClick={() => setTool('brush')}>
              <Icon name="brush" size={24} />
              <span>{t('wm.brush')}</span>
            </button>
            <button className="ve-act" aria-pressed={tool === 'erase'} onClick={() => setTool('erase')} disabled={!hasMask}>
              <Icon name="eraser" size={24} />
              <span>{t('wm.erase')}</span>
            </button>
            <button className="ve-act" onClick={clearMask} disabled={!hasMask}>
              <Icon name="refresh" size={24} />
              <span>{t('wm.clearMask')}</span>
            </button>
            <button
              className="ve-act"
              onClick={async () => {
                const w = work.current;
                if (!w) return;
                const blob = await encodeCanvas(w, 'png', 1);
                handoffImage(new File([blob], `${baseName(file.name)}.png`, { type: 'image/png' }), 'crop');
                location.hash = '/photo';
              }}
            >
              <Icon name="crop" size={24} />
              <span>{t('wm.cropEdges')}</span>
            </button>
          </div>
          <div className="ve-row">
            <span className="ve-row-label">{t('wm.brushSize')}</span>
            <input type="range" min={6} max={160} value={size} onChange={(e) => setSize(+e.target.value)} />
          </div>
          <button className="btn primary big block" onClick={() => remove(false)} disabled={!hasMask || !!busy}>
            <Icon name="wand" /> {t('wm.removeAI')}
          </button>
          {mode === 'pro' && (
            <button className="btn block" onClick={() => remove(true)} disabled={!hasMask || !!busy}>
              <Icon name="zap" size={18} /> {t('wm.removeBasic')}
            </button>
          )}
          <p className="small muted" style={{ margin: 0 }}>{t('wm.tip')}</p>
          <button className="btn ghost" onClick={onOther}>
            <Icon name="folder" size={18} /> {t('wm.other')}
          </button>
        </div>
      </div>

      {busy && <BusySheet busy={busy} />}
      {save && work.current && <SaveImage canvas={work.current} name={baseName(file.name)} lang={lang} onClose={() => setSave(false)} />}
    </div>
  );
}

function BusySheet({ busy }: { busy: { label: string; got?: number; total?: number } }) {
  const { t } = useSettings();
  return (
    <div className="overlay">
      <div className="sheet" role="status">
        <h2>{busy.label}</h2>
        {busy.total ? (
          <>
            <div className="bar">
              <i style={{ width: `${Math.round(((busy.got ?? 0) / busy.total) * 100)}%` }} />
            </div>
            <p className="muted">
              {(busy.got ?? 0).toFixed(1)} / {busy.total.toFixed(0)} MB · {t('ai.onceOnly')}
            </p>
          </>
        ) : (
          <p className="muted">{t('ai.wait')}</p>
        )}
      </div>
    </div>
  );
}

function SaveImage({ canvas, name, lang, onClose }: { canvas: HTMLCanvasElement; name: string; lang: 'th' | 'en'; onClose: () => void }) {
  const { t } = useSettings();
  const [fmt, setFmt] = useState<ImageFormat>('jpg');
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <div className="overlay" onClick={busy ? undefined : onClose}>
      <div className="sheet" onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h2>{file ? t('pe.saved') : t('pe.save')}</h2>
          <button className="btn ghost icon-only" onClick={onClose} aria-label={t('common.close')}>
            <Icon name="x" />
          </button>
        </div>
        {!file ? (
          <>
            <div className="chips" style={{ marginTop: 12 }}>
              {(['jpg', 'png', 'webp'] as ImageFormat[]).map((f) => (
                <button key={f} className="chip" aria-pressed={fmt === f} onClick={() => setFmt(f)}>
                  {f.toUpperCase()} <small>{t(`pe.fmt.${f}` as DictKey)}</small>
                </button>
              ))}
            </div>
            <button
              className="btn primary big block go"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                const blob = await encodeCanvas(canvas, fmt, 0.93);
                setFile(new File([blob], `${name}-clean.${fmt}`, { type: blob.type }));
                setBusy(false);
              }}
            >
              <Icon name="zap" /> {t('pe.makeFile')}
            </button>
          </>
        ) : (
          <>
            <p className="muted" style={{ margin: 0 }}>
              {file.name} · {formatBytes(file.size, lang)}
            </p>
            <div className="save-bar">
              <button className="btn primary big" onClick={() => shareFiles([file])}>
                <Icon name="share" /> {t('save.one')}
              </button>
              <button className="btn big" onClick={() => download(file)}>
                <Icon name="download" /> {t('save.download')}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// =============================== วิดีโอ ===============================

type Key = { t: number; x: number; y: number; w: number; h: number };
type Region = { id: string; method: 'blur' | 'fill'; moving: boolean; keys: Key[] };

function boxAt(r: Region, time: number): Key {
  const ks = r.keys;
  if (ks.length === 1 || !r.moving || time <= ks[0].t) return ks[0];
  if (time >= ks[ks.length - 1].t) return ks[ks.length - 1];
  for (let i = 0; i < ks.length - 1; i++) {
    const a = ks[i];
    const b = ks[i + 1];
    if (time >= a.t && time <= b.t) {
      const f = (time - a.t) / Math.max(1e-6, b.t - a.t);
      return { t: time, x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, w: a.w + (b.w - a.w) * f, h: a.h + (b.h - a.h) * f };
    }
  }
  return ks[0];
}

/** ทำให้บริเวณหนึ่งของภาพมองไม่เห็นลายน้ำ */
function applyEffect(ctx: CanvasRenderingContext2D, W: number, H: number, r: Region, k: Key) {
  const x = Math.max(0, Math.floor(k.x * W));
  const y = Math.max(0, Math.floor(k.y * H));
  const w = Math.min(W - x, Math.ceil(k.w * W));
  const h = Math.min(H - y, Math.ceil(k.h * H));
  if (w < 2 || h < 2) return;
  if (r.method === 'blur') {
    // เบลอแรง: ย่อเล็กแล้วขยายกลับ 2 รอบ
    const s = Math.max(2, Math.round(Math.max(w, h) / 14));
    const tmp = document.createElement('canvas');
    tmp.width = Math.max(1, Math.round(w / s));
    tmp.height = Math.max(1, Math.round(h / s));
    const t2 = tmp.getContext('2d')!;
    t2.imageSmoothingQuality = 'high';
    t2.drawImage(ctx.canvas, x, y, w, h, 0, 0, tmp.width, tmp.height);
    ctx.save();
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(tmp, 0, 0, tmp.width, tmp.height, x, y, w, h);
    t2.drawImage(ctx.canvas, x, y, w, h, 0, 0, tmp.width, tmp.height);
    ctx.drawImage(tmp, 0, 0, tmp.width, tmp.height, x, y, w, h);
    ctx.restore();
  } else {
    // เติมสีรอบข้าง: คำนวณที่ความละเอียดต่ำ (เร็วขึ้นมาก และเนียนกว่า) แล้วขยายกลับเฉพาะในกรอบ
    const m = Math.max(4, Math.round(Math.max(w, h) * 0.08));
    const ex = Math.max(0, x - m);
    const ey = Math.max(0, y - m);
    const ew = Math.min(W - ex, w + m * 2);
    const eh = Math.min(H - ey, h + m * 2);
    const sc = Math.min(1, 140 / Math.max(ew, eh));
    const sw = Math.max(4, Math.round(ew * sc));
    const sh = Math.max(4, Math.round(eh * sc));
    const tmp = document.createElement('canvas');
    tmp.width = sw;
    tmp.height = sh;
    const tctx = tmp.getContext('2d', { willReadFrequently: true })!;
    tctx.drawImage(ctx.canvas, ex, ey, ew, eh, 0, 0, sw, sh);
    const img = tctx.getImageData(0, 0, sw, sh);
    const hole = new Uint8Array(sw * sh);
    const hx0 = Math.floor((x - ex) * sc) - 1;
    const hy0 = Math.floor((y - ey) * sc) - 1;
    const hx1 = Math.ceil((x + w - ex) * sc) + 1;
    const hy1 = Math.ceil((y + h - ey) * sc) + 1;
    for (let yy = Math.max(0, hy0); yy < Math.min(sh, hy1); yy++) for (let xx = Math.max(0, hx0); xx < Math.min(sw, hx1); xx++) hole[yy * sw + xx] = 1;
    diffuseFill(img.data, hole, sw, sh);
    tctx.putImageData(img, 0, 0);
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(tmp, 0, 0, sw, sh, ex, ey, ew, eh);
    ctx.restore();
  }
}

function VideoWatermark({ info, onOther, picker }: { info: MediaInfo; onOther: () => void; picker: React.ReactNode }) {
  const { t, mode, lang } = useSettings();
  const toast = useToast();
  const setToolbar = useToolbar();
  const [url] = useState(() => URL.createObjectURL(info.file));
  const [regions, setRegions] = useState<Region[]>([]);
  const [sel, setSel] = useState<string | null>(null);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [box, setBox] = useState({ w: 0, h: 0 });
  const [run, setRun] = useState<{ progress: number; started: number } | null>(null);
  const [result, setResult] = useState<File | null>(null);
  const history = useRef<Region[][]>([]);
  const videoRef = useRef<HTMLVideoElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const abort = useRef(false);
  const drag = useRef<{ kind: 'move' | 'size'; id: string; x0: number; y0: number; k0: Key } | null>(null);
  const fps = info.fps && info.fps > 1 ? info.fps : 30;
  const W = info.width ?? 1280;
  const H = info.height ?? 720;

  useEffect(() => () => URL.revokeObjectURL(url), [url]);

  useLayoutEffect(() => {
    const wrap = wrapRef.current?.parentElement;
    if (!wrap) return;
    const fit = () => {
      const k = Math.min((wrap.clientWidth - 32) / W, (window.innerHeight * 0.55) / H);
      setBox({ w: Math.floor(W * k), h: Math.floor(H * k) });
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(wrap);
    return () => ro.disconnect();
  }, [W, H]);

  const commit = (next: Region[]) => {
    history.current.push(regions);
    setRegions(next);
  };

  const addRegion = () => {
    const r: Region = { id: Math.random().toString(36).slice(2), method: 'blur', moving: false, keys: [{ t: time, x: 0.65, y: 0.82, w: 0.3, h: 0.12 }] };
    commit([...regions, r]);
    setSel(r.id);
  };

  /** บันทึกตำแหน่งกรอบ: ลายน้ำนิ่ง = แก้ตำแหน่งเดียว · ลายน้ำขยับ = จดตำแหน่งตามเวลาปัจจุบัน */
  const placeKey = (r: Region, k: Key): Region => {
    if (!r.moving) return { ...r, keys: [{ ...k, t: 0 }] };
    const tol = 1.5 / fps;
    const others = r.keys.filter((x) => Math.abs(x.t - time) > tol);
    return { ...r, keys: [...others, { ...k, t: time }].sort((a, b) => a.t - b.t) };
  };

  const onBoxDown = (e: React.PointerEvent, r: Region, kind: 'move' | 'size') => {
    e.stopPropagation();
    videoRef.current?.pause();
    setSel(r.id);
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    history.current.push(regions);
    drag.current = { kind, id: r.id, x0: e.clientX, y0: e.clientY, k0: boxAt(r, time) };
  };
  const onBoxMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || !box.w) return;
    const dx = (e.clientX - d.x0) / box.w;
    const dy = (e.clientY - d.y0) / box.h;
    const k = d.k0;
    const nk =
      d.kind === 'move'
        ? { ...k, x: Math.max(0, Math.min(1 - k.w, k.x + dx)), y: Math.max(0, Math.min(1 - k.h, k.y + dy)) }
        : { ...k, w: Math.max(0.02, Math.min(1 - k.x, k.w + dx)), h: Math.max(0.02, Math.min(1 - k.y, k.h + dy)) };
    setRegions((rs) => rs.map((r) => (r.id === d.id ? placeKey(r, nk) : r)));
  };
  const onBoxUp = () => (drag.current = null);

  const selected = regions.find((r) => r.id === sel);
  const update = (id: string, patch: Partial<Region>) => commit(regions.map((r) => (r.id === id ? { ...r, ...patch } : r)));

  const exportVideo = async () => {
    if (!regions.length) return;
    abort.current = false;
    const started = performance.now();
    setRun({ progress: 0, started });
    const release = await keepAwake();
    const input = new Input({ source: new BlobSource(info.file), formats: ALL_FORMATS });
    const sink = await makeSink(false);
    const output = new Output({ format: new Mp4OutputFormat({ fastStart: false }), target: sink.target });
    let conv: Conversion | null = null;
    try {
      const codec = await getFirstEncodableVideoCodec(['avc', 'hevc'], { width: W, height: H });
      if (!codec) throw new Error('no-encoder');
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d')!;
      const audioFriendly = !info.hasAudio || info.audioCodec === 'aac' || info.audioCodec === 'mp3';
      if (!audioFriendly) await ensureAac();
      const bitrate = Math.round(Math.max(1_500_000, Math.min(20_000_000, (info.videoBitrate ?? 6_000_000) * 1.05)));
      conv = await Conversion.init({
        input,
        output,
        tracks: 'primary',
        video: {
          codec,
          quality: new Quality({ bitrate }),
          allowTransformationMetadata: false,
          forceTranscode: true,
          process: (sample) => {
            const w = sample.displayWidth;
            const h = sample.displayHeight;
            if (canvas.width !== w || canvas.height !== h) {
              canvas.width = w;
              canvas.height = h;
            }
            sample.drawWithFit(ctx, { fit: 'fill' });
            for (const r of regions) applyEffect(ctx, w, h, r, boxAt(r, sample.timestamp));
            return canvas;
          },
        },
        audio: audioFriendly ? {} : { codec: 'aac', quality: new Quality({ bitrate: 128_000 }), forceTranscode: true },
      });
      if (!conv.isValid) throw new Error('invalid');
      conv.onProgress = (p) => {
        if (abort.current) conv?.cancel();
        setRun({ progress: p, started });
      };
      await conv.execute();
      const blob = await sink.finish();
      setResult(new File([blob], `${baseName(info.name)}-clean.mp4`, { type: 'video/mp4' }));
    } catch (e) {
      await sink.abort();
      if (!abort.current) {
        console.error(e);
        toast(t('result.failed'));
      }
    } finally {
      input.dispose();
      release();
      setRun(null);
    }
  };

  useEffect(() => {
    setToolbar({
      canUndo: history.current.length > 0,
      onUndo: () => {
        const prev = history.current.pop();
        if (prev) setRegions(prev);
      },
      exportLabel: t('wm.exportVideo'),
      onExport: exportVideo,
      exportDisabled: !regions.length || !!run,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [setToolbar, regions, run, t]);
  useEffect(() => () => setToolbar(null), [setToolbar]);

  const step = (n: number) => {
    const v = videoRef.current;
    if (!v) return;
    v.pause();
    v.currentTime = Math.max(0, Math.min(info.duration ?? 0, v.currentTime + n / fps));
  };

  return (
    <div className="pe-empty">
    <div className="fr">
      {picker}
      <div className="fr-top">
        <div className="card fr-player">
          <div className="wm-video-area">
            <div ref={wrapRef} className="wm-video-wrap" style={{ width: box.w, height: box.h }}>
              <video ref={videoRef} src={`${url}#t=0.001`} playsInline preload="auto" controls={false} onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)} onSeeked={(e) => setTime(e.currentTarget.currentTime)} />
              {regions.map((r) => {
                const k = boxAt(r, time);
                return (
                  <div
                    key={r.id}
                    className={`wm-box ${r.id === sel ? 'sel' : ''} ${r.method}`}
                    style={{ left: k.x * box.w, top: k.y * box.h, width: k.w * box.w, height: k.h * box.h }}
                    onPointerDown={(e) => onBoxDown(e, r, 'move')}
                    onPointerMove={onBoxMove}
                    onPointerUp={onBoxUp}
                    onPointerCancel={onBoxUp}
                  >
                    <span className="wm-size" onPointerDown={(e) => onBoxDown(e, r, 'size')} onPointerMove={onBoxMove} onPointerUp={onBoxUp} onPointerCancel={onBoxUp} />
                  </div>
                );
              })}
            </div>
          </div>
          <div className="wm-scrub">
          <input
            type="range"
            min={0}
            max={info.duration ?? 0}
            step={1 / fps}
            value={time}
            onChange={(e) => {
              const v = videoRef.current;
              if (v) {
                v.pause();
                v.currentTime = +e.target.value;
              }
              setTime(+e.target.value);
            }}
            aria-label={t('wm.scrub')}
          />
          </div>
          <div className="fr-controls">
            <button className="btn" onClick={() => step(-1)} aria-label={t('fr.prevFrame')}>
              <Icon name="stepBack" />
            </button>
            <button
              className="btn primary icon-only ve-play"
              aria-label={playing ? t('ve.pause') : t('ve.play')}
              onClick={() => {
                const v = videoRef.current;
                if (!v) return;
                if (v.paused) v.play().catch(() => {});
                else v.pause();
              }}
            >
              <Icon name={playing ? 'pause' : 'play'} />
            </button>
            <span className="ve-time">
              <b>{formatDuration(time)}</b> / {formatDuration(info.duration ?? 0)}
            </span>
            <button className="btn" onClick={() => step(1)} aria-label={t('fr.nextFrame')}>
              <Icon name="stepFwd" />
            </button>
          </div>
        </div>

        <div className="card panel fr-options">
          {mode === 'beginner' && <p className="ve-help">{t('wm.help.video')}</p>}
          <button className="btn primary big block" onClick={addRegion}>
            <Icon name="plus" /> {t('wm.addBox')}
          </button>
          {selected && (
            <>
              <div className="field">
                <div className="label">{t('wm.method')}</div>
                <div className="chips">
                  <button className="chip" aria-pressed={selected.method === 'blur'} onClick={() => update(selected.id, { method: 'blur' })}>
                    {t('wm.method.blur')}
                  </button>
                  <button className="chip" aria-pressed={selected.method === 'fill'} onClick={() => update(selected.id, { method: 'fill' })}>
                    {t('wm.method.fill')}
                  </button>
                </div>
              </div>
              <label className="switch">
                <input
                  type="checkbox"
                  checked={selected.moving}
                  onChange={(e) => update(selected.id, { moving: e.target.checked, keys: e.target.checked ? selected.keys.map((k) => ({ ...k, t: time })) : [selected.keys[0]] })}
                />
                {t('wm.moving')}
              </label>
              {selected.moving && (
                <>
                  <p className="small muted" style={{ margin: '0 0 6px' }}>{t('wm.moving.help')}</p>
                  <div className="chips">
                    {selected.keys.map((k, i) => (
                      <span key={i} className="chip" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        <button
                          className="btn ghost"
                          style={{ minHeight: 32, padding: '0 4px' }}
                          onClick={() => {
                            const v = videoRef.current;
                            if (v) v.currentTime = k.t;
                          }}
                        >
                          📍 {formatDuration(k.t)}
                        </button>
                        {selected.keys.length > 1 && (
                          <button
                            className="btn ghost danger"
                            style={{ minHeight: 32, padding: '0 4px' }}
                            aria-label={t('ve.delete')}
                            onClick={() => update(selected.id, { keys: selected.keys.filter((_, j) => j !== i) })}
                          >
                            <Icon name="x" size={16} />
                          </button>
                        )}
                      </span>
                    ))}
                  </div>
                </>
              )}
              <button
                className="btn ghost danger"
                style={{ marginTop: 8 }}
                onClick={() => {
                  commit(regions.filter((r) => r.id !== selected.id));
                  setSel(null);
                }}
              >
                <Icon name="trash" size={18} /> {t('wm.deleteBox')}
              </button>
            </>
          )}
          <button className="btn primary big block go" onClick={exportVideo} disabled={!regions.length || !!run}>
            <Icon name="zap" /> {t('wm.exportVideo')}
          </button>
          <p className="small muted">{t('wm.videoNote')}</p>
          <button className="btn ghost" onClick={onOther}>
            <Icon name="folder" size={18} /> {t('wm.other')}
          </button>
        </div>
      </div>

      {run && (
        <div className="overlay">
          <div className="sheet">
            <h2>{t('ve.export.working')}</h2>
            <div className="bar">
              <i style={{ width: `${Math.round(run.progress * 100)}%` }} />
            </div>
            <span className="pct">{Math.round(run.progress * 100)}%</span>
            <div className="tip warn">
              <Icon name="alert" />
              <div>{t('run.dontLeave')}</div>
            </div>
            <button className="btn big block danger" style={{ marginTop: 18 }} onClick={() => (abort.current = true)}>
              <Icon name="stop" /> {t('run.cancel')}
            </button>
          </div>
        </div>
      )}
      {result && (
        <div className="overlay" onClick={() => setResult(null)}>
          <div className="sheet" onClick={(e) => e.stopPropagation()}>
            <h2>{t('ve.export.done')}</h2>
            <p className="muted" style={{ margin: 0 }}>
              {result.name} · {formatBytes(result.size, lang)}
            </p>
            <ResultVideo file={result} />
            <div className="save-bar">
              <button className="btn primary big" onClick={() => shareFiles([result])}>
                <Icon name="share" /> {t('save.one')}
              </button>
              <button className="btn big" onClick={() => download(result)}>
                <Icon name="download" /> {t('save.download')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
    </div>
  );
}

function ResultVideo({ file }: { file: File }) {
  const [u] = useState(() => URL.createObjectURL(file));
  useEffect(() => () => URL.revokeObjectURL(u), [u]);
  return <video className="preview" src={u} controls playsInline />;
}
