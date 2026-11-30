import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useSettings } from '../../settings';
import { useToast, useToolbar } from '../../App';
import { Icon } from '../../components/Icon';
import { useHistory } from '../../hooks/useHistory';
import { decodeImage, encodeCanvas } from '../../media/image';
import { formatBytes, shareFiles, download } from '../../media/save';
import { baseName } from '../../media/probe';
import { takeHandoffImage } from '../../handoff';
import { kvGet, kvSet, kvDelete } from '../video/db';
import { ensureFonts } from '../video/render';
import { uid } from '../video/model';
import type { DictKey } from '../../i18n';
import type { ImageFormat } from '../../media/types';
import {
  ADJUST_KEYS,
  FILTERS,
  applyAdjust,
  aspectValue,
  drawLayers,
  fitCropToAspect,
  hitLayer,
  initialPhotoState,
  orientedSize,
  renderCrop,
  renderFull,
  renderGeometry,
  type Adjust,
  type FilterId,
  type Layer,
  type LayerBox,
  type PhotoState,
  type Rect,
} from './pipeline';

type Tab = 'crop' | 'adjust' | 'filter' | 'text' | 'overlay';
type Source = { file: File; full: ImageBitmap; preview: HTMLCanvasElement };
type Overlay = { bitmap: ImageBitmap; blob: Blob };
type Session = { file: Blob; name: string; type: string; state: PhotoState; overlays: { id: string; blob: Blob }[] };

const SESSION_KEY = 'photo-session';
const PREVIEW_MAX = 1600;

async function makeSource(file: File): Promise<Source> {
  const full = await decodeImage(file);
  const k = Math.min(1, PREVIEW_MAX / Math.max(full.width, full.height));
  const preview = document.createElement('canvas');
  preview.width = Math.max(1, Math.round(full.width * k));
  preview.height = Math.max(1, Math.round(full.height * k));
  const ctx = preview.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(full, 0, 0, preview.width, preview.height);
  return { file, full, preview };
}

const ADJUST_ICON: Record<keyof Adjust, string> = {
  exposure: 'sun',
  brightness: 'sun',
  contrast: 'contrast',
  highlights: 'sun',
  shadows: 'moon',
  saturation: 'drop',
  warmth: 'thermo',
  tint: 'drop',
  fade: 'cloud',
  sharpen: 'target',
  vignette: 'target',
};

export function PhotoEditor() {
  const { t, mode, lang } = useSettings();
  const toast = useToast();
  const setToolbar = useToolbar();
  const hist = useHistory<PhotoState>(initialPhotoState());
  const s = hist.state;
  const [src, setSrc] = useState<Source | null>(null);
  const [loading, setLoading] = useState(true);
  const overlays = useRef(new Map<string, Overlay>());
  const [ovVersion, setOvVersion] = useState(0);
  const [tab, setTab] = useState<Tab>('adjust');
  const [adjKey, setAdjKey] = useState<keyof Adjust>('brightness');
  const [selLayer, setSelLayer] = useState<string | null>(null);
  const [showExport, setShowExport] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const overlayInput = useRef<HTMLInputElement>(null);
  const boxesRef = useRef<LayerBox[]>([]);
  const [cssBox, setCssBox] = useState({ w: 0, h: 0, left: 0, top: 0 });
  const pro = mode === 'pro';

  // ---------- เปิดรูป ----------
  const openFile = useCallback(
    async (file: File, state?: PhotoState, ovs?: { id: string; blob: Blob }[]) => {
      setLoading(true);
      try {
        const source = await makeSource(file);
        overlays.current.forEach((o) => o.bitmap.close());
        overlays.current.clear();
        for (const o of ovs ?? []) overlays.current.set(o.id, { bitmap: await createImageBitmap(o.blob), blob: o.blob });
        setOvVersion((n) => n + 1);
        setSrc((old) => {
          old?.full.close();
          return source;
        });
        hist.reset(state ?? initialPhotoState());
        setSelLayer(null);
      } catch {
        toast(t('err.cannotRead'));
      } finally {
        setLoading(false);
      }
    },
    [hist, toast, t],
  );

  useEffect(() => {
    (async () => {
      await ensureFonts();
      const incoming = takeHandoffImage();
      if (incoming) {
        await openFile(incoming);
        return;
      }
      const sess = await kvGet<Session>(SESSION_KEY);
      if (sess?.file) await openFile(new File([sess.file], sess.name, { type: sess.type }), { ...initialPhotoState(), ...sess.state }, sess.overlays);
      else setLoading(false);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---------- บันทึกงานค้าง ----------
  useEffect(() => {
    if (!src) return;
    const h = setTimeout(() => {
      const sess: Session = {
        file: src.file,
        name: src.file.name,
        type: src.file.type,
        state: s,
        overlays: [...overlays.current].filter(([id]) => s.layers.some((l) => l.imageId === id)).map(([id, o]) => ({ id, blob: o.blob })),
      };
      kvSet(SESSION_KEY, sess).catch(() => {});
    }, 500);
    return () => clearTimeout(h);
  }, [s, src, ovVersion]);

  // ---------- วาดภาพตัวอย่าง ----------
  const geo = useMemo(() => {
    if (!src) return null;
    return renderGeometry(src.preview, src.preview.width, src.preview.height, { ...s, crop: { x: 0, y: 0, w: 1, h: 1 } });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src, s.rotate, s.flipH, s.flipV, s.straighten]);

  const cropKey = tab === 'crop' ? 'full' : JSON.stringify(s.crop);
  const base = useMemo(() => {
    if (!geo) return null;
    const c = tab === 'crop' ? renderCrop(geo, { x: 0, y: 0, w: 1, h: 1 }) : renderCrop(geo, s.crop);
    return applyAdjust(c, s);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [geo, cropKey, s.adjust, s.filter, s.filterStrength]);

  useEffect(() => {
    const c = canvasRef.current;
    if (!c || !base) return;
    const id = requestAnimationFrame(() => {
      c.width = base.width;
      c.height = base.height;
      const ctx = c.getContext('2d')!;
      ctx.drawImage(base, 0, 0);
      boxesRef.current = tab === 'crop' ? [] : drawLayers(ctx, c.width, c.height, s.layers, new Map([...overlays.current].map(([k, v]) => [k, v.bitmap])), selLayer ?? undefined);
      layoutCanvas();
    });
    return () => cancelAnimationFrame(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base, s.layers, selLayer, ovVersion, tab]);

  const layoutCanvas = useCallback(() => {
    const stage = stageRef.current;
    const c = canvasRef.current;
    if (!stage || !c || !c.width) return;
    const pad = 16;
    const sw = stage.clientWidth - pad * 2;
    const sh = stage.clientHeight - pad * 2;
    const k = Math.min(sw / c.width, sh / c.height);
    const w = Math.floor(c.width * k);
    const h = Math.floor(c.height * k);
    c.style.width = `${w}px`;
    c.style.height = `${h}px`;
    setCssBox({ w, h, left: (stage.clientWidth - w) / 2, top: (stage.clientHeight - h) / 2 });
  }, []);

  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const ro = new ResizeObserver(layoutCanvas);
    ro.observe(stage);
    return () => ro.disconnect();
  }, [layoutCanvas, src]);

  // ---------- แถบด้านบน ----------
  useEffect(() => {
    setToolbar({
      canUndo: hist.canUndo,
      onUndo: hist.undo,
      exportLabel: t('pe.save'),
      exportHint: t('pe.save.hint'),
      onExport: () => setShowExport(true),
      exportDisabled: !src,
    });
  }, [setToolbar, hist.canUndo, hist.undo, src, t]);
  useEffect(() => () => setToolbar(null), [setToolbar]);

  // ---------- ลากข้อความ/รูปซ้อนบนภาพ ----------
  const drag = useRef<{ kind: 'move' | 'transform'; id: string; x0: number; y0: number; layer: Layer; d0?: number; a0?: number } | null>(null);
  const toCanvasPt = (clientX: number, clientY: number) => {
    const c = canvasRef.current!;
    const r = c.getBoundingClientRect();
    return { x: ((clientX - r.left) / r.width) * c.width, y: ((clientY - r.top) / r.height) * c.height, W: c.width, H: c.height };
  };
  const onCanvasDown = (e: React.PointerEvent) => {
    if (tab === 'crop') return;
    const pt = toCanvasPt(e.clientX, e.clientY);
    const hit = hitLayer(boxesRef.current, pt.x, pt.y);
    if (!hit) {
      setSelLayer(null);
      return;
    }
    const layer = s.layers.find((l) => l.id === hit.id)!;
    setSelLayer(hit.id);
    setTab(layer.kind === 'text' ? 'text' : 'overlay');
    hist.checkpoint();
    drag.current = { kind: 'move', id: hit.id, x0: pt.x, y0: pt.y, layer };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onHandleDown = (e: React.PointerEvent) => {
    e.stopPropagation();
    const layer = s.layers.find((l) => l.id === selLayer);
    if (!layer) return;
    const pt = toCanvasPt(e.clientX, e.clientY);
    const cx = layer.x * pt.W;
    const cy = layer.y * pt.H;
    hist.checkpoint();
    drag.current = { kind: 'transform', id: layer.id, x0: pt.x, y0: pt.y, layer, d0: Math.hypot(pt.x - cx, pt.y - cy), a0: Math.atan2(pt.y - cy, pt.x - cx) };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onDragMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const pt = toCanvasPt(e.clientX, e.clientY);
    const L = d.layer;
    let patch: Partial<Layer>;
    if (d.kind === 'move') {
      patch = { x: Math.max(0, Math.min(1, L.x + (pt.x - d.x0) / pt.W)), y: Math.max(0, Math.min(1, L.y + (pt.y - d.y0) / pt.H)) };
    } else {
      const cx = L.x * pt.W;
      const cy = L.y * pt.H;
      const dist = Math.hypot(pt.x - cx, pt.y - cy);
      const ang = Math.atan2(pt.y - cy, pt.x - cx);
      let rot = L.rotation + ang - d.a0!;
      // ดูดเข้ามุมตรงเมื่อใกล้ 0°/90°
      const snap = Math.round(rot / (Math.PI / 2)) * (Math.PI / 2);
      if (Math.abs(rot - snap) < 0.06) rot = snap;
      patch = { scale: Math.max(0.01, Math.min(3, L.scale * (dist / d.d0!))), rotation: rot };
    }
    hist.set((prev) => ({ ...prev, layers: prev.layers.map((l) => (l.id === d.id ? { ...l, ...patch } : l)) }), false);
  };
  const onDragEnd = () => (drag.current = null);

  const selBox = boxesRef.current.find((b) => b.id === selLayer);
  const handlePos = (() => {
    const c = canvasRef.current;
    if (!selBox || !c || !c.width || tab === 'crop') return null;
    const k = cssBox.w / c.width;
    const cos = Math.cos(selBox.rotation);
    const sin = Math.sin(selBox.rotation);
    const hx = selBox.w / 2;
    const hy = selBox.h / 2;
    return { left: cssBox.left + (selBox.cx + hx * cos - hy * sin) * k, top: cssBox.top + (selBox.cy + hx * sin + hy * cos) * k };
  })();

  // ---------- คำสั่ง ----------
  const setState = (patch: Partial<PhotoState>, record = true) => hist.set((prev) => ({ ...prev, ...patch }), record);
  const updateLayer = (id: string, patch: Partial<Layer>, record = true) =>
    hist.set((prev) => ({ ...prev, layers: prev.layers.map((l) => (l.id === id ? { ...l, ...patch } : l)) }), record);
  const selected = s.layers.find((l) => l.id === selLayer);

  const addTextLayer = () => {
    const L: Layer = { id: uid(), kind: 'text', x: 0.5, y: 0.5, scale: 0.08, rotation: 0, opacity: 1, text: t('pe.text.default'), color: '#ffffff', box: false };
    hist.set((prev) => ({ ...prev, layers: [...prev.layers, L] }));
    setSelLayer(L.id);
  };
  const addOverlay = async (file: File) => {
    try {
      const bmp = await decodeImage(file);
      const id = uid();
      overlays.current.set(id, { bitmap: bmp, blob: file });
      setOvVersion((n) => n + 1);
      const L: Layer = { id: uid(), kind: 'image', x: 0.5, y: 0.5, scale: 0.4, rotation: 0, opacity: 1, imageId: id };
      hist.set((prev) => ({ ...prev, layers: [...prev.layers, L] }));
      setSelLayer(L.id);
    } catch {
      toast(t('err.cannotRead'));
    }
  };
  const reorderLayer = (id: string, dir: 1 | -1) =>
    hist.set((prev) => {
      const i = prev.layers.findIndex((l) => l.id === id);
      const j = i + dir;
      if (i < 0 || j < 0 || j >= prev.layers.length) return prev;
      const layers = [...prev.layers];
      [layers[i], layers[j]] = [layers[j], layers[i]];
      return { ...prev, layers };
    });

  const oSize = src ? orientedSize(src.full.width, src.full.height, s) : { w: 1, h: 1 };

  /** หมุน 90° แล้วจัดกรอบครอปใหม่ให้ได้สัดส่วนเดิมที่เลือกไว้ */
  const rotateBy = (deg: 90 | 270) => {
    const rotate = ((s.rotate + deg) % 360) as PhotoState['rotate'];
    const o = orientedSize(src!.full.width, src!.full.height, { ...s, rotate });
    const full = { x: 0, y: 0, w: 1, h: 1 };
    setState({ rotate, crop: s.cropAspect === 'free' ? full : fitCropToAspect(full, aspectValue(s.cropAspect, o.w, o.h), o.w, o.h) });
  };

  // ---------- ไม่มีรูป ----------
  if (!src) {
    return (
      <div className="pe-empty">
        <input ref={fileInput} type="file" accept="image/*,.heic,.heif" className="sr-only" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) openFile(f); }} />
        <button className="drop" onClick={() => fileInput.current?.click()} disabled={loading}>
          <span className="big-ico">
            <Icon name="image" size={38} />
          </span>
          <h3>{loading ? t('compress.reading') : t('pe.pick')}</h3>
          <p>{t('pe.pick.sub')}</p>
        </button>
      </div>
    );
  }

  const tabs: { id: Tab; icon: string; label: DictKey }[] = [
    { id: 'crop', icon: 'crop', label: 'pe.tab.crop' },
    { id: 'adjust', icon: 'sliders', label: 'pe.tab.adjust' },
    { id: 'filter', icon: 'wand', label: 'pe.tab.filter' },
    { id: 'text', icon: 'text', label: 'pe.tab.text' },
    { id: 'overlay', icon: 'image', label: 'pe.tab.overlay' },
  ];

  return (
    <div className={`ve pe ${mode}`}>
      <input ref={fileInput} type="file" accept="image/*,.heic,.heif" className="sr-only" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) openFile(f); }} />
      <input ref={overlayInput} type="file" accept="image/*,.heic,.heif" className="sr-only" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) addOverlay(f); }} />

      <div className="ve-stage" ref={stageRef} onPointerMove={onDragMove} onPointerUp={onDragEnd} onPointerCancel={onDragEnd}>
        <canvas ref={canvasRef} className="ve-canvas" onPointerDown={onCanvasDown} />
        {tab === 'crop' && cssBox.w > 0 && (
          <CropOverlay
            box={cssBox}
            crop={s.crop}
            ratio={aspectValue(s.cropAspect, oSize.w, oSize.h)}
            pxRatio={oSize.w / oSize.h}
            onStart={hist.checkpoint}
            onChange={(crop) => setState({ crop }, false)}
          />
        )}
        {handlePos && (
          <span
            className="pe-handle"
            style={{ left: handlePos.left, top: handlePos.top }}
            onPointerDown={onHandleDown}
            onPointerMove={onDragMove}
            onPointerUp={onDragEnd}
            onPointerCancel={onDragEnd}
            aria-label={t('pe.handle')}
            title={t('pe.handle')}
          >
            <Icon name="refresh" size={16} stroke={2.6} />
          </span>
        )}
      </div>

      <div className="ve-bottom">
        <div className="pe-tabs" role="tablist">
          {tabs.map((tb) => (
            <button key={tb.id} role="tab" aria-selected={tab === tb.id} className="pe-tab" onClick={() => setTab(tb.id)}>
              <Icon name={tb.icon} size={22} />
              <span>{t(tb.label)}</span>
            </button>
          ))}
        </div>

        <div className="ve-text-editor pe-panel">
          {mode === 'beginner' && <p className="ve-help">{t(`pe.help.${tab}` as DictKey)}</p>}

          {tab === 'crop' && (
            <>
              <div className="chips">
                {['free', 'original', '1:1', '4:5', '3:4', '16:9', '9:16', '3:2'].map((a) => (
                  <button
                    key={a}
                    className="chip"
                    aria-pressed={s.cropAspect === a}
                    onClick={() => setState({ cropAspect: a, crop: a === 'free' ? s.crop : fitCropToAspect(s.crop, aspectValue(a, oSize.w, oSize.h), oSize.w, oSize.h) })}
                  >
                    {a === 'free' ? t('pe.crop.free') : a === 'original' ? t('pe.crop.original') : a}
                  </button>
                ))}
              </div>
              <div className="ve-actions" style={{ marginTop: 4 }}>
                <button className="ve-act" onClick={() => rotateBy(270)}>
                  <Icon name="rotateL" size={24} />
                  <span>{t('pe.rotateLeft')}</span>
                </button>
                <button className="ve-act" onClick={() => rotateBy(90)}>
                  <Icon name="rotateR" size={24} />
                  <span>{t('pe.rotateRight')}</span>
                </button>
                <button className="ve-act" aria-pressed={s.flipH} onClick={() => setState({ flipH: !s.flipH })}>
                  <Icon name="flipH" size={24} />
                  <span>{t('pe.flipH')}</span>
                </button>
                <button className="ve-act" aria-pressed={s.flipV} onClick={() => setState({ flipV: !s.flipV })}>
                  <Icon name="flipV" size={24} />
                  <span>{t('pe.flipV')}</span>
                </button>
                <button className="ve-act" onClick={() => setState({ crop: { x: 0, y: 0, w: 1, h: 1 }, cropAspect: 'free', straighten: 0 })}>
                  <Icon name="refresh" size={24} />
                  <span>{t('pe.crop.reset')}</span>
                </button>
              </div>
              <div className="ve-row">
                <span className="ve-row-label">
                  {t('pe.straighten')} {s.straighten.toFixed(1)}°
                </span>
                <input type="range" min={-45} max={45} step={0.5} value={s.straighten} onPointerDown={hist.checkpoint} onChange={(e) => setState({ straighten: +e.target.value }, false)} />
              </div>
            </>
          )}

          {tab === 'adjust' &&
            (pro ? (
              ADJUST_KEYS.map((k) => (
                <AdjustSlider key={k} k={k} value={s.adjust[k]} onStart={hist.checkpoint} onChange={(v) => setState({ adjust: { ...s.adjust, [k]: v } }, false)} />
              ))
            ) : (
              <>
                <div className="chips pe-adj-chips">
                  {(['brightness', 'contrast', 'saturation', 'warmth', 'shadows', 'highlights', 'sharpen', 'vignette', 'fade'] as (keyof Adjust)[]).map((k) => (
                    <button key={k} className="chip" aria-pressed={adjKey === k} onClick={() => setAdjKey(k)}>
                      {t(`pe.adj.${k}` as DictKey)}
                      {s.adjust[k] !== 0 && <small> {s.adjust[k] > 0 ? '+' : ''}{s.adjust[k]}</small>}
                    </button>
                  ))}
                </div>
                <p className="small muted" style={{ margin: 0 }}>{t(`pe.adjHint.${adjKey}` as DictKey)}</p>
                <AdjustSlider k={adjKey} value={s.adjust[adjKey]} onStart={hist.checkpoint} onChange={(v) => setState({ adjust: { ...s.adjust, [adjKey]: v } }, false)} />
              </>
            ))}
          {tab === 'adjust' && (
            <button className="btn" onClick={() => setState({ adjust: { ...s.adjust, ...Object.fromEntries(ADJUST_KEYS.map((k) => [k, 0])) } })}>
              <Icon name="refresh" size={18} /> {t('pe.adj.reset')}
            </button>
          )}

          {tab === 'filter' && <FilterGrid src={src} state={s} onPick={(f) => setState({ filter: f, filterStrength: 100 })} />}
          {tab === 'filter' && s.filter !== 'none' && (
            <div className="ve-row">
              <span className="ve-row-label">
                {t('pe.filter.strength')} {s.filterStrength}%
              </span>
              <input type="range" min={0} max={100} value={s.filterStrength} onPointerDown={hist.checkpoint} onChange={(e) => setState({ filterStrength: +e.target.value }, false)} />
            </div>
          )}

          {(tab === 'text' || tab === 'overlay') && (
            <>
              <div className="ve-actions">
                {tab === 'text' ? (
                  <button className="ve-act" onClick={addTextLayer}>
                    <Icon name="plus" size={24} />
                    <span>{t('pe.text.add')}</span>
                  </button>
                ) : (
                  <button className="ve-act" onClick={() => overlayInput.current?.click()}>
                    <Icon name="plus" size={24} />
                    <span>{t('pe.overlay.add')}</span>
                  </button>
                )}
                {selected && (
                  <>
                    <button className="ve-act" onClick={() => reorderLayer(selected.id, 1)} disabled={s.layers.indexOf(selected) === s.layers.length - 1}>
                      <Icon name="up" size={24} />
                      <span>{t('pe.layer.front')}</span>
                    </button>
                    <button className="ve-act" onClick={() => reorderLayer(selected.id, -1)} disabled={s.layers.indexOf(selected) === 0}>
                      <Icon name="down" size={24} />
                      <span>{t('pe.layer.back')}</span>
                    </button>
                    <button className="ve-act" onClick={() => updateLayer(selected.id, { rotation: 0 })} disabled={!selected.rotation}>
                      <Icon name="refresh" size={24} />
                      <span>{t('pe.layer.straight')}</span>
                    </button>
                    <button
                      className="ve-act"
                      onClick={() => {
                        const copy = { ...selected, id: uid(), x: Math.min(0.95, selected.x + 0.04), y: Math.min(0.95, selected.y + 0.04) };
                        hist.set((prev) => ({ ...prev, layers: [...prev.layers, copy] }));
                        setSelLayer(copy.id);
                      }}
                    >
                      <Icon name="copy" size={24} />
                      <span>{t('ve.duplicate')}</span>
                    </button>
                    <button
                      className="ve-act danger"
                      onClick={() => {
                        hist.set((prev) => ({ ...prev, layers: prev.layers.filter((l) => l.id !== selected.id) }));
                        setSelLayer(null);
                      }}
                    >
                      <Icon name="trash" size={24} />
                      <span>{t('ve.delete')}</span>
                    </button>
                  </>
                )}
              </div>
              {selected?.kind === 'text' && tab === 'text' && (
                <>
                  <textarea value={selected.text} rows={2} onFocus={hist.checkpoint} onChange={(e) => updateLayer(selected.id, { text: e.target.value }, false)} aria-label={t('ve.text.label')} />
                  <div className="ve-row">
                    <span className="ve-row-label">{t('ve.text.color')}</span>
                    <div className="chips">
                      {['#ffffff', '#ffd400', '#ff5a3c', '#34c759', '#3aa0ff', '#ff6fb5', '#000000'].map((c) => (
                        <button key={c} className="swatch" style={{ background: c }} aria-pressed={selected.color === c} aria-label={c} onClick={() => updateLayer(selected.id, { color: c })} />
                      ))}
                      <label className="switch" style={{ minHeight: 40, marginLeft: 6 }}>
                        <input type="checkbox" checked={!!selected.box} onChange={(e) => updateLayer(selected.id, { box: e.target.checked })} />
                        {t('ve.text.box')}
                      </label>
                    </div>
                  </div>
                </>
              )}
              {selected && ((selected.kind === 'text' && tab === 'text') || (selected.kind === 'image' && tab === 'overlay')) && (
                <>
                  <div className="ve-row">
                    <span className="ve-row-label">{t('ve.text.size')}</span>
                    <input
                      type="range"
                      min={selected.kind === 'text' ? 0.02 : 0.05}
                      max={selected.kind === 'text' ? 0.3 : 1.5}
                      step={0.005}
                      value={selected.scale}
                      onPointerDown={hist.checkpoint}
                      onChange={(e) => updateLayer(selected.id, { scale: +e.target.value }, false)}
                    />
                  </div>
                  <div className="ve-row">
                    <span className="ve-row-label">
                      {t('pe.opacity')} {Math.round(selected.opacity * 100)}%
                    </span>
                    <input type="range" min={0.1} max={1} step={0.01} value={selected.opacity} onPointerDown={hist.checkpoint} onChange={(e) => updateLayer(selected.id, { opacity: +e.target.value }, false)} />
                  </div>
                </>
              )}
              {!selected && s.layers.some((l) => (tab === 'text' ? l.kind === 'text' : l.kind === 'image')) && <p className="small muted">{t('pe.layer.tapToSelect')}</p>}
            </>
          )}

          <button
            className="btn ghost"
            style={{ marginTop: 6 }}
            onClick={() => {
              if (confirm(t('pe.newConfirm'))) {
                kvDelete(SESSION_KEY);
                fileInput.current?.click();
              }
            }}
          >
            <Icon name="folder" size={18} /> {t('pe.openOther')}
          </button>
        </div>
      </div>

      {showExport && <ExportImageSheet src={src} state={s} overlays={overlays.current} lang={lang} onClose={() => setShowExport(false)} />}
    </div>
  );
}

function AdjustSlider({ k, value, onStart, onChange }: { k: keyof Adjust; value: number; onStart: () => void; onChange: (v: number) => void }) {
  const { t } = useSettings();
  const min = k === 'sharpen' || k === 'vignette' || k === 'fade' ? 0 : -100;
  return (
    <div className="ve-row">
      <span className="ve-row-label">
        <Icon name={ADJUST_ICON[k]} size={16} /> {t(`pe.adj.${k}` as DictKey)} <b>{value > 0 ? '+' : ''}{value}</b>
      </span>
      <input type="range" min={min} max={100} value={value} onPointerDown={onStart} onDoubleClick={() => onChange(0)} onChange={(e) => onChange(+e.target.value)} aria-label={t(`pe.adj.${k}` as DictKey)} />
    </div>
  );
}

function FilterGrid({ src, state, onPick }: { src: Source; state: PhotoState; onPick: (f: FilterId) => void }) {
  const { t } = useSettings();
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  useEffect(() => {
    let alive = true;
    const urls: string[] = [];
    (async () => {
      const k = 160 / Math.max(src.preview.width, src.preview.height);
      const geo = renderGeometry(src.preview, src.preview.width, src.preview.height, state, k);
      const out: Record<string, string> = {};
      for (const f of Object.keys(FILTERS) as FilterId[]) {
        const c = applyAdjust(renderCrop(geo, state.crop), { ...state, filter: f, filterStrength: 100 });
        const url = c.toDataURL('image/jpeg', 0.7);
        urls.push(url);
        out[f] = url;
        if (!alive) return;
        await new Promise((r) => setTimeout(r, 0));
      }
      if (alive) setThumbs(out);
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src, state.rotate, state.flipH, state.flipV, state.straighten, state.crop, state.adjust]);
  return (
    <div className="pe-filters">
      {(Object.keys(FILTERS) as FilterId[]).map((f) => (
        <button key={f} className="pe-filter" aria-pressed={state.filter === f} onClick={() => onPick(f)}>
          <span style={thumbs[f] ? { backgroundImage: `url(${thumbs[f]})` } : undefined} />
          {t(`pe.filter.${f}` as DictKey)}
        </button>
      ))}
    </div>
  );
}

function CropOverlay({
  box,
  crop,
  ratio,
  pxRatio,
  onStart,
  onChange,
}: {
  box: { w: number; h: number; left: number; top: number };
  crop: Rect;
  ratio: number | null;
  /** กว้าง/สูง ของภาพหลังหมุน */
  pxRatio: number;
  onStart: () => void;
  onChange: (r: Rect) => void;
}) {
  const d = useRef<{ kind: string; x0: number; y0: number; c0: Rect } | null>(null);
  const down = (kind: string) => (e: React.PointerEvent) => {
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    d.current = { kind, x0: e.clientX, y0: e.clientY, c0: crop };
    onStart();
  };
  const move = (e: React.PointerEvent) => {
    const g = d.current;
    if (!g) return;
    const dx = (e.clientX - g.x0) / box.w;
    const dy = (e.clientY - g.y0) / box.h;
    const c = g.c0;
    const MIN = 0.05;
    let { x, y, w, h } = c;
    if (g.kind === 'move') {
      x = Math.min(1 - w, Math.max(0, c.x + dx));
      y = Math.min(1 - h, Math.max(0, c.y + dy));
    } else {
      const left = g.kind.includes('l');
      const top = g.kind.includes('t');
      let x1 = left ? Math.min(c.x + c.w - MIN, Math.max(0, c.x + dx)) : c.x;
      let x2 = left ? c.x + c.w : Math.max(c.x + MIN, Math.min(1, c.x + c.w + dx));
      let y1 = top ? Math.min(c.y + c.h - MIN, Math.max(0, c.y + dy)) : c.y;
      let y2 = top ? c.y + c.h : Math.max(c.y + MIN, Math.min(1, c.y + c.h + dy));
      if (ratio) {
        // คงสัดส่วน: ความกว้าง (ปกติ) = ความสูง (ปกติ) × ratio / pxRatio
        const nr = ratio / pxRatio;
        let nw = x2 - x1;
        let nh = nw / nr;
        if (top ? y2 - nh < 0 : y1 + nh > 1) {
          nh = top ? y2 : 1 - y1;
          nw = nh * nr;
        }
        if (left) x1 = x2 - nw;
        else x2 = x1 + nw;
        if (top) y1 = y2 - nh;
        else y2 = y1 + nh;
        if (x1 < 0 || x2 > 1) return;
      }
      x = x1;
      y = y1;
      w = x2 - x1;
      h = y2 - y1;
    }
    onChange({ x, y, w, h });
  };
  const up = () => (d.current = null);
  const st = { left: box.left + crop.x * box.w, top: box.top + crop.y * box.h, width: crop.w * box.w, height: crop.h * box.h };
  return (
    <div className="crop-rect" style={st} onPointerDown={down('move')} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
      <i className="g1" />
      <i className="g2" />
      {['tl', 'tr', 'bl', 'br'].map((k) => (
        <span key={k} className={`crop-h ${k}`} onPointerDown={down(k)} onPointerMove={move} onPointerUp={up} onPointerCancel={up} />
      ))}
    </div>
  );
}

function ExportImageSheet({ src, state, overlays, lang, onClose }: { src: Source; state: PhotoState; overlays: Map<string, Overlay>; lang: 'th' | 'en'; onClose: () => void }) {
  const { t } = useSettings();
  const [fmt, setFmt] = useState<ImageFormat>(src.file.type === 'image/png' ? 'png' : 'jpg');
  const [quality, setQuality] = useState(0.92);
  const [maxSide, setMaxSide] = useState(0);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ file: File; url: string } | null>(null);
  useEffect(() => () => {
    if (result) URL.revokeObjectURL(result.url);
  }, [result]);
  const o = orientedSize(src.full.width, src.full.height, state);
  let w = Math.round(o.w * state.crop.w);
  let h = Math.round(o.h * state.crop.h);
  if (maxSide && Math.max(w, h) > maxSide) {
    const k = maxSide / Math.max(w, h);
    w = Math.round(w * k);
    h = Math.round(h * k);
  }
  const go = async () => {
    setBusy(true);
    await new Promise((r) => setTimeout(r, 30));
    try {
      const canvas = renderFull(src.full, state, new Map([...overlays].map(([k, v]) => [k, v.bitmap])), maxSide);
      const blob = await encodeCanvas(canvas, fmt, quality);
      canvas.width = canvas.height = 0;
      const file = new File([blob], `${baseName(src.file.name)}-edit.${fmt}`, { type: blob.type });
      setResult({ file, url: URL.createObjectURL(file) });
    } catch (e) {
      console.error(e);
      alert(t('result.failed'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="overlay" onClick={busy ? undefined : onClose}>
      <div className="sheet" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h2>{result ? t('pe.saved') : t('pe.save')}</h2>
          <button className="btn ghost icon-only" onClick={onClose} aria-label={t('common.close')} disabled={busy}>
            <Icon name="x" />
          </button>
        </div>
        {!result ? (
          <>
            <div className="field">
              <div className="label">{t('ve.export.format')}</div>
              <div className="chips">
                {(['jpg', 'png', 'webp'] as ImageFormat[]).map((f) => (
                  <button key={f} className="chip" aria-pressed={fmt === f} onClick={() => setFmt(f)}>
                    {f.toUpperCase()}
                    <small>{t(`pe.fmt.${f}` as DictKey)}</small>
                  </button>
                ))}
              </div>
            </div>
            {fmt !== 'png' && (
              <div className="field">
                <div className="label">{t('pro.quality')}</div>
                <div className="chips">
                  {(
                    [
                      [0.95, 'pe.q.best'],
                      [0.85, 'pe.q.balanced'],
                      [0.7, 'pe.q.small'],
                    ] as [number, DictKey][]
                  ).map(([q, k]) => (
                    <button key={q} className="chip" aria-pressed={Math.abs(quality - q) < 0.03} onClick={() => setQuality(q)}>
                      {t(k)}
                    </button>
                  ))}
                </div>
              </div>
            )}
            <div className="field">
              <div className="label">{t('pe.size')}</div>
              <div className="chips">
                {[0, 4096, 2048, 1080].map((m) => (
                  <button key={m} className="chip" aria-pressed={maxSide === m} onClick={() => setMaxSide(m)}>
                    {m ? `${m}px` : t('pro.original')}
                  </button>
                ))}
              </div>
            </div>
            <div className="summary">
              <span className="muted">
                {w}×{h} · {fmt.toUpperCase()}
              </span>
            </div>
            <button className="btn primary big block go" onClick={go} disabled={busy}>
              <Icon name={busy ? 'refresh' : 'zap'} /> {busy ? t('pe.rendering') : t('pe.makeFile')}
            </button>
          </>
        ) : (
          <>
            <p className="muted" style={{ margin: 0 }}>
              {result.file.name} · {formatBytes(result.file.size, lang)}
            </p>
            <img className="preview" src={result.url} alt="" />
            <div className="save-bar">
              <button className="btn primary big" onClick={() => shareFiles([result.file])}>
                <Icon name="share" /> {t('save.one')}
              </button>
              <button className="btn big" onClick={() => download(result.file)}>
                <Icon name="download" /> {t('save.download')}
              </button>
            </div>
            <p className="small muted" style={{ margin: '10px 0 0' }}>
              {t('save.hint')}
            </p>
          </>
        )}
      </div>
    </div>
  );
}
