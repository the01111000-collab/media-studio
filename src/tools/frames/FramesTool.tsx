import { useCallback, useEffect, useRef, useState } from 'react';
import { ALL_FORMATS, BlobSource, CanvasSink, Input, type InputVideoTrack } from 'mediabunny';
import { useSettings } from '../../settings';
import { useToast, useToolbar } from '../../App';
import { Icon } from '../../components/Icon';
import { probe, baseName } from '../../media/probe';
import { encodeCanvas, decodeImage } from '../../media/image';
import { formatBytes, formatDuration, shareFiles, download, keepAwake } from '../../media/save';
import { handoffImage } from '../../handoff';
import type { MediaInfo, ImageFormat } from '../../media/types';
import type { DictKey } from '../../i18n';

type Frame = { id: string; t: number; blob: Blob; url: string; selected: boolean; format: ImageFormat };
type Mode = 'manual' | 'auto';
type AutoKind = 'interval' | 'count' | 'every';

const MAX_FRAMES = 500;

/** เวลาแบบมีทศนิยม เช่น 0:02.5 */
function tenth(t: number) {
  const m = Math.floor(t / 60);
  return `${m}:${(t - m * 60).toFixed(1).padStart(4, '0')}`;
}

function stamp(t: number) {
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}m${s.toFixed(2).padStart(5, '0')}s`;
}

async function canvasFrom(wc: HTMLCanvasElement | OffscreenCanvas): Promise<HTMLCanvasElement> {
  if (wc instanceof HTMLCanvasElement) return wc;
  const c = document.createElement('canvas');
  c.width = wc.width;
  c.height = wc.height;
  c.getContext('2d')!.drawImage(wc, 0, 0);
  return c;
}

export function FramesTool() {
  const { t, mode: uiMode, lang } = useSettings();
  const toast = useToast();
  const setToolbar = useToolbar();
  const [info, setInfo] = useState<MediaInfo | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [frames, setFrames] = useState<Frame[]>([]);
  const [mode, setMode] = useState<Mode>('manual');
  const [autoKind, setAutoKind] = useState<AutoKind>('interval');
  const [interval, setIntervalSec] = useState(1);
  const [count, setCount] = useState(10);
  const [range, setRange] = useState<{ start: number; end: number } | null>(null);
  const [format, setFormat] = useState<ImageFormat>('jpg');
  const [progress, setProgress] = useState<number | null>(null);
  const [current, setCurrent] = useState(0);
  const [preview, setPreview] = useState<Frame | null>(null);
  const [loading, setLoading] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const inputRef = useRef<Input | null>(null);
  const trackRef = useRef<InputVideoTrack | null>(null);
  const sinkRef = useRef<CanvasSink | null>(null);
  const abortRef = useRef(false);
  const undoStack = useRef<Frame[][]>([]);
  const [, force] = useState(0);
  const pro = uiMode === 'pro';
  const fps = info?.fps && info.fps > 1 ? info.fps : 30;
  const dur = info?.duration ?? 0;

  const pushUndo = (list: Frame[]) => {
    undoStack.current.push(list);
    force((n) => n + 1);
  };

  const open = async (file: File) => {
    setLoading(true);
    try {
      const i = await probe(file);
      if (i.kind !== 'video' || !i.hasVideo) {
        toast(t('fr.notVideo'));
        return;
      }
      inputRef.current?.dispose();
      inputRef.current = null;
      trackRef.current = null;
      sinkRef.current = null;
      if (i.fastReadable) {
        const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
        const track = await input.getPrimaryVideoTrack();
        if (track && (await track.canDecode())) {
          inputRef.current = input;
          trackRef.current = track;
          sinkRef.current = new CanvasSink(track, { poolSize: 0 });
        } else input.dispose();
      }
      if (url) URL.revokeObjectURL(url);
      setUrl(URL.createObjectURL(file));
      setInfo(i);
      setRange(null);
      setCurrent(0);
    } finally {
      setLoading(false);
    }
  };

  useEffect(
    () => () => {
      inputRef.current?.dispose();
    },
    [],
  );

  // ---------- เก็บภาพจากเวลาที่กำหนด ----------
  const grabAt = useCallback(
    async (time: number): Promise<HTMLCanvasElement | null> => {
      const sink = sinkRef.current;
      if (sink) {
        const wc = await sink.getCanvas(time);
        if (wc) return canvasFrom(wc.canvas);
      }
      // สำรอง: วาดจากตัวเล่นวิดีโอ
      const v = videoRef.current;
      if (!v || !v.videoWidth) return null;
      const c = document.createElement('canvas');
      c.width = v.videoWidth;
      c.height = v.videoHeight;
      c.getContext('2d')!.drawImage(v, 0, 0);
      return c;
    },
    [],
  );

  const toFrame = async (c: HTMLCanvasElement, time: number): Promise<Frame> => {
    const blob = await encodeCanvas(c, format, 0.93);
    return { id: `${time.toFixed(4)}-${Math.random().toString(36).slice(2, 7)}`, t: time, blob, url: URL.createObjectURL(blob), selected: true, format };
  };

  const captureNow = async () => {
    const v = videoRef.current;
    if (!v) return;
    v.pause();
    const time = v.currentTime;
    const c = await grabAt(time);
    if (!c) {
      toast(t('fr.grabFail'));
      return;
    }
    const f = await toFrame(c, time);
    pushUndo(frames);
    setFrames((prev) => [...prev, f].sort((a, b) => a.t - b.t));
    toast(t('fr.captured', { t: tenth(time) }));
  };

  const plannedTimes = (): number[] => {
    const s = range?.start ?? 0;
    const e = range?.end ?? dur;
    const out: number[] = [];
    if (e <= s) return out;
    if (autoKind === 'interval') for (let x = s; x < e && out.length < MAX_FRAMES; x += interval) out.push(x);
    else if (autoKind === 'count') {
      const n = Math.max(1, Math.min(MAX_FRAMES, count));
      for (let i = 0; i < n; i++) out.push(s + ((e - s) * (i + 0.5)) / n);
    } else for (let x = s; x < e && out.length < MAX_FRAMES; x += 1 / fps) out.push(x);
    return out;
  };
  const planned = info ? plannedTimes() : [];
  const tooMany = autoKind === 'every' && (range?.end ?? dur) - (range?.start ?? 0) > MAX_FRAMES / fps;

  const runAuto = async () => {
    if (!info || !planned.length) return;
    abortRef.current = false;
    setProgress(0);
    const release = await keepAwake();
    const got: Frame[] = [];
    try {
      const sink = sinkRef.current;
      if (sink) {
        let i = 0;
        const iter = autoKind === 'every' ? sink.canvases(planned[0], planned[planned.length - 1] + 1 / fps) : sink.canvasesAtTimestamps(planned);
        for await (const wc of iter) {
          if (abortRef.current) break;
          if (wc) got.push(await toFrame(await canvasFrom(wc.canvas), wc.timestamp));
          i++;
          setProgress(Math.min(1, i / planned.length));
          if (got.length >= MAX_FRAMES) break;
        }
      } else {
        // ไฟล์ที่ตัวแปลงเร็วอ่านไม่ได้: ใช้ตัวเล่นวิดีโอเลื่อนไปทีละจุด
        const v = videoRef.current!;
        v.pause();
        for (let i = 0; i < planned.length; i++) {
          if (abortRef.current) break;
          await new Promise<void>((res) => {
            const on = () => {
              v.removeEventListener('seeked', on);
              res();
            };
            v.addEventListener('seeked', on);
            v.currentTime = planned[i];
          });
          const c = await grabAt(planned[i]);
          if (c) got.push(await toFrame(c, planned[i]));
          setProgress((i + 1) / planned.length);
        }
      }
    } catch (e) {
      console.error(e);
      toast(t('fr.grabFail'));
    } finally {
      release();
      setProgress(null);
    }
    if (got.length) {
      pushUndo(frames);
      setFrames((prev) => [...prev, ...got].sort((a, b) => a.t - b.t));
      toast(t('fr.gotN', { n: got.length }));
    }
  };

  const selected = frames.filter((f) => f.selected);

  const filesFor = async (list: Frame[]) => {
    const name = info ? baseName(info.name) : 'frame';
    const out: File[] = [];
    for (const f of list) {
      let blob = f.blob;
      if (f.format !== format) {
        const bmp = await decodeImage(f.blob);
        const c = document.createElement('canvas');
        c.width = bmp.width;
        c.height = bmp.height;
        c.getContext('2d')!.drawImage(bmp, 0, 0);
        bmp.close();
        blob = await encodeCanvas(c, format, 0.93);
      }
      out.push(new File([blob], `${name}_${stamp(f.t)}.${format}`, { type: blob.type }));
    }
    return out;
  };

  const saveSelected = async () => {
    if (!selected.length) return;
    const files = await filesFor(selected);
    const r = await shareFiles(files);
    if (r === 'downloaded') toast(t('save.downloaded'));
  };

  const saveZip = async () => {
    if (!selected.length) return;
    const { zipSync } = await import('fflate');
    const files = await filesFor(selected);
    const entries: Record<string, [Uint8Array, { level: 0 }]> = {};
    for (const f of files) entries[f.name] = [new Uint8Array(await f.arrayBuffer()), { level: 0 }];
    const zip = zipSync(entries);
    download(new File([zip as Uint8Array<ArrayBuffer>], `${info ? baseName(info.name) : 'frames'}_frames.zip`, { type: 'application/zip' }));
  };

  useEffect(() => {
    setToolbar({
      canUndo: undoStack.current.length > 0,
      onUndo: () => {
        const prev = undoStack.current.pop();
        if (prev) setFrames(prev);
        force((n) => n + 1);
      },
      exportLabel: selected.length ? t('fr.saveN', { n: selected.length }) : t('nav.export'),
      exportHint: t('save.hint'),
      onExport: saveSelected,
      exportDisabled: !selected.length,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [setToolbar, frames, format, t, undoStack.current.length]);
  useEffect(() => () => setToolbar(null), [setToolbar]);

  if (!info || !url) {
    return (
      <>
        <input ref={fileInput} type="file" accept="video/*,.mkv,.mov,.avi,.webm" className="sr-only" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) open(f); }} />
        <button className="drop" onClick={() => fileInput.current?.click()} disabled={loading}>
          <span className="big-ico">
            <Icon name="frames" size={38} />
          </span>
          <h3>{loading ? t('compress.reading') : t('fr.pick')}</h3>
          <p>{t('fr.pick.sub')}</p>
        </button>
      </>
    );
  }

  const step = (n: number) => {
    const v = videoRef.current;
    if (!v) return;
    v.pause();
    v.currentTime = Math.max(0, Math.min(dur, v.currentTime + n / fps));
  };

  return (
    <div className="fr">
      <input ref={fileInput} type="file" accept="video/*,.mkv,.mov,.avi,.webm" className="sr-only" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) open(f); }} />
      <div className="fr-top">
        <div className="card fr-player">
          <video ref={videoRef} src={`${url}#t=0.001`} controls playsInline preload="auto" onTimeUpdate={(e) => setCurrent(e.currentTarget.currentTime)} onSeeked={(e) => setCurrent(e.currentTarget.currentTime)} />
          <div className="fr-controls">
            <button className="btn" onClick={() => step(-1)} aria-label={t('fr.prevFrame')} title={t('fr.prevFrame')}>
              <Icon name="stepBack" />
              {!pro && <span className="hide-narrow">{t('fr.prevFrame')}</span>}
            </button>
            <span className="ve-time">
              <b>{tenth(current)}</b>
              {pro && <small> · {Math.round(current * fps)}f</small>}
            </span>
            <button className="btn" onClick={() => step(1)} aria-label={t('fr.nextFrame')} title={t('fr.nextFrame')}>
              {!pro && <span className="hide-narrow">{t('fr.nextFrame')}</span>}
              <Icon name="stepFwd" />
            </button>
          </div>
          <p className="small muted" style={{ margin: '0 12px 12px' }}>
            {info.name} · {info.width}×{info.height} · {formatDuration(dur)} · {Math.round(fps)} fps
          </p>
        </div>

        <div className="card panel fr-options">
          <div className="seg" role="group">
            <button aria-pressed={mode === 'manual'} onClick={() => setMode('manual')}>
              {t('fr.mode.manual')}
              <small>{t('fr.mode.manual.sub')}</small>
            </button>
            <button aria-pressed={mode === 'auto'} onClick={() => setMode('auto')}>
              {t('fr.mode.auto')}
              <small>{t('fr.mode.auto.sub')}</small>
            </button>
          </div>

          {mode === 'manual' ? (
            <>
              <p className="muted small" style={{ margin: '12px 0' }}>
                {t('fr.manual.help')}
              </p>
              <button className="btn primary big block" onClick={captureNow}>
                <Icon name="camera" /> {t('fr.capture')}
              </button>
            </>
          ) : (
            <>
              <div className="field">
                <div className="label">{t('fr.auto.how')}</div>
                <div className="chips">
                  <button className="chip" aria-pressed={autoKind === 'interval'} onClick={() => setAutoKind('interval')}>
                    {t('fr.auto.interval')}
                  </button>
                  <button className="chip" aria-pressed={autoKind === 'count'} onClick={() => setAutoKind('count')}>
                    {t('fr.auto.count')}
                  </button>
                  {pro && (
                    <button className="chip" aria-pressed={autoKind === 'every'} onClick={() => setAutoKind('every')}>
                      {t('fr.auto.every')}
                    </button>
                  )}
                </div>
              </div>
              {autoKind === 'interval' && (
                <div className="chips" style={{ marginTop: 10 }}>
                  {[0.5, 1, 2, 5, 10, 30].map((s) => (
                    <button key={s} className="chip" aria-pressed={interval === s} onClick={() => setIntervalSec(s)}>
                      {t('fr.everyN', { n: s })}
                    </button>
                  ))}
                </div>
              )}
              {autoKind === 'count' && (
                <div className="chips" style={{ marginTop: 10 }}>
                  {[5, 10, 20, 50, 100].map((n) => (
                    <button key={n} className="chip" aria-pressed={count === n} onClick={() => setCount(n)}>
                      {t('fr.nImages', { n })}
                    </button>
                  ))}
                </div>
              )}
              <div className="field">
                <div className="label">{t('fr.range')}</div>
                <div className="chips">
                  <button className="chip" aria-pressed={!range} onClick={() => setRange(null)}>
                    {t('fr.range.all')}
                  </button>
                  <button className="chip" onClick={() => setRange({ start: current, end: Math.max(current + 0.1, range?.end ?? dur) })}>
                    {t('fr.range.startHere')}
                  </button>
                  <button className="chip" onClick={() => setRange({ start: Math.min(range?.start ?? 0, current - 0.1), end: current })}>
                    {t('fr.range.endHere')}
                  </button>
                </div>
                {range && (
                  <div className="hint small muted">
                    {formatDuration(range.start)} – {formatDuration(range.end)}
                  </div>
                )}
              </div>
              {tooMany && <div className="warns small" style={{ marginTop: 8 }}>{t('fr.tooMany', { n: MAX_FRAMES })}</div>}
              <button className="btn primary big block go" onClick={runAuto} disabled={!planned.length || progress != null}>
                <Icon name="grid" /> {t('fr.extract', { n: planned.length })}
              </button>
            </>
          )}
          <div className="field">
            <div className="label">{t('fr.format')}</div>
            <div className="chips">
              {(['jpg', 'png', 'webp'] as ImageFormat[]).map((f) => (
                <button key={f} className="chip" aria-pressed={format === f} onClick={() => setFormat(f)}>
                  {f.toUpperCase()} <small>{t(`pe.fmt.${f}` as DictKey)}</small>
                </button>
              ))}
            </div>
          </div>
          <button className="btn ghost" style={{ marginTop: 10 }} onClick={() => fileInput.current?.click()}>
            <Icon name="folder" size={18} /> {t('fr.other')}
          </button>
        </div>
      </div>

      {frames.length > 0 && (
        <section style={{ marginTop: 18 }}>
          <div className="fr-tray-head">
            <div className="section-title" style={{ margin: 0 }}>
              {t('fr.tray', { n: frames.length, s: selected.length })}
            </div>
            <span style={{ flex: 1 }} />
            <button className="btn ghost" onClick={() => setFrames((prev) => prev.map((f) => ({ ...f, selected: selected.length !== prev.length })))}>
              <Icon name="checkSq" size={18} /> {selected.length === frames.length ? t('fr.selectNone') : t('fr.selectAll')}
            </button>
            <button
              className="btn ghost danger"
              disabled={!selected.length}
              onClick={() => {
                pushUndo(frames);
                setFrames((prev) => prev.filter((f) => !f.selected));
              }}
            >
              <Icon name="trash" size={18} /> {t('fr.deleteSel')}
            </button>
          </div>
          <div className="fr-grid">
            {frames.map((f) => (
              <div key={f.id} className={`fr-item ${f.selected ? 'sel' : ''}`}>
                <button className="fr-img" style={{ backgroundImage: `url(${f.url})` }} onClick={() => setPreview(f)} aria-label={formatDuration(f.t)} />
                <label className="fr-check">
                  <input type="checkbox" checked={f.selected} onChange={(e) => setFrames((prev) => prev.map((x) => (x.id === f.id ? { ...x, selected: e.target.checked } : x)))} />
                  <span>{tenth(f.t)}</span>
                </label>
              </div>
            ))}
          </div>
          <div className="save-bar">
            <button className="btn primary big" onClick={saveSelected} disabled={!selected.length}>
              <Icon name="share" /> {t('fr.saveN', { n: selected.length })}
            </button>
            {(pro || selected.length > 20) && (
              <button className="btn big" onClick={saveZip} disabled={!selected.length}>
                <Icon name="download" /> {t('fr.zip')}
              </button>
            )}
          </div>
          <p className="small muted">{selected.length > 20 ? t('fr.manyHint') : t('save.hint')}</p>
        </section>
      )}

      {progress != null && (
        <div className="overlay">
          <div className="sheet">
            <h2>{t('fr.extracting')}</h2>
            <div className="bar">
              <i style={{ width: `${Math.round(progress * 100)}%` }} />
            </div>
            <span className="pct">{Math.round(progress * 100)}%</span>
            <button className="btn big block danger" style={{ marginTop: 18 }} onClick={() => (abortRef.current = true)}>
              <Icon name="stop" /> {t('run.cancel')}
            </button>
          </div>
        </div>
      )}

      {preview && (
        <div className="overlay" onClick={() => setPreview(null)}>
          <div className="sheet" onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h2>{tenth(preview.t)}</h2>
              <button className="btn ghost icon-only" onClick={() => setPreview(null)} aria-label={t('common.close')}>
                <Icon name="x" />
              </button>
            </div>
            <p className="muted small" style={{ margin: 0 }}>
              {preview.format.toUpperCase()} · {formatBytes(preview.blob.size, lang)}
            </p>
            <img className="preview" src={preview.url} alt="" />
            <div className="save-bar">
              <button
                className="btn primary big"
                onClick={async () => {
                  const [file] = await filesFor([preview]);
                  handoffImage(file);
                  location.hash = '/photo';
                }}
              >
                <Icon name="image" /> {t('fr.toPhoto')}
              </button>
              <button
                className="btn big"
                onClick={async () => {
                  const [file] = await filesFor([preview]);
                  handoffImage(file, 'cutout');
                  location.hash = '/photo';
                }}
              >
                <Icon name="cutout" /> {t('fr.toCutout')}
              </button>
              <button
                className="btn big"
                onClick={async () => {
                  const files = await filesFor([preview]);
                  shareFiles(files);
                }}
              >
                <Icon name="share" /> {t('save.one')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
