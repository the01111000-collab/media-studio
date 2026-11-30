import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSettings } from '../../settings';
import { useToast, useToolbar } from '../../App';
import { Icon } from '../../components/Icon';
import { probe } from '../../media/probe';
import { makePlan, presetToCustom } from '../../media/plan';
import { cleanupTemp, CanceledError, runJob } from '../../media/convert';
import { formatBytes, formatDuration, keepAwake, shareFiles, download } from '../../media/save';
import type { Custom, MediaInfo, Plan, Preset, Result } from '../../media/types';
import { useHistory } from '../../hooks/useHistory';
import { OptionsPanel } from './OptionsPanel';
import type { DictKey } from '../../i18n';

type State = { files: MediaInfo[]; preset: Preset; custom: Custom };

type ItemStatus = 'wait' | 'run' | 'done' | 'error' | 'canceled';
type RunItem = { id: string; status: ItemStatus; progress: number; stage?: string; result?: Result; error?: string };
type RunState = { items: RunItem[]; startedAt: number; finished: boolean; hiddenDuringRun: boolean };

const ACCEPT =
  'video/*,audio/*,image/*,.mkv,.avi,.flv,.wmv,.mts,.m2ts,.ts,.3gp,.webm,.mov,.mp4,.m4v,.mpg,.mpeg,.ogv,.vob,.mp3,.m4a,.aac,.wav,.ogg,.opus,.flac,.wma,.aiff,.amr,.heic,.heif,.webp,.avif,.bmp,.tif,.tiff';

export function CompressPage() {
  const { t, mode, lang } = useSettings();
  const toast = useToast();
  const setToolbar = useToolbar();
  const hist = useHistory<State>({ files: [], preset: 'line', custom: presetToCustom('line') });
  const { files, preset, custom } = hist.state;
  const [probing, setProbing] = useState(0);
  const [over, setOver] = useState(false);
  const [run, setRun] = useState<RunState | null>(null);
  const [showRun, setShowRun] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [, tick] = useState(0);

  useEffect(() => {
    cleanupTemp();
  }, []);

  const plans = useMemo(() => {
    const m = new Map<string, Plan>();
    for (const f of files) if (!f.error) m.set(f.id, makePlan(f, custom));
    return m;
  }, [files, custom]);

  const totals = useMemo(() => {
    let before = 0;
    let after = 0;
    for (const f of files) {
      const p = plans.get(f.id);
      if (!p) continue;
      before += f.size;
      after += isFinite(p.estimate) ? p.estimate : f.size;
    }
    return { before, after };
  }, [files, plans]);

  // ---------- เพิ่มไฟล์ ----------
  const addFiles = useCallback(
    async (list: FileList | File[]) => {
      const arr = Array.from(list);
      if (!arr.length) return;
      setProbing((n) => n + arr.length);
      for (const file of arr) {
        try {
          const info = await probe(file);
          hist.set((s) => ({ ...s, files: [...s.files, info] }));
        } catch {
          toast(t('err.cannotRead'));
        } finally {
          setProbing((n) => n - 1);
        }
      }
    },
    [hist, toast, t],
  );

  const removeFile = (id: string) => hist.set((s) => ({ ...s, files: s.files.filter((f) => f.id !== id) }));

  const choosePreset = (p: Preset) => hist.set((s) => ({ ...s, preset: p, custom: presetToCustom(p, s.custom) }));
  const updateCustom = (patch: Partial<Custom>) => hist.set((s) => ({ ...s, custom: { ...s.custom, ...patch } }));

  // ---------- เริ่มทำงาน ----------
  const usable = files.filter((f) => !f.error);
  const results = run?.items.filter((i) => i.result).map((i) => i.result!) ?? [];

  const start = useCallback(async () => {
    if (!usable.length || (run && !run.finished)) return;
    const ac = new AbortController();
    abortRef.current = ac;
    const items: RunItem[] = usable.map((f) => ({ id: f.id, status: 'wait', progress: 0 }));
    const state: RunState = { items, startedAt: performance.now(), finished: false, hiddenDuringRun: false };
    setRun({ ...state });
    setShowRun(true);
    const release = await keepAwake();
    const onVis = () => {
      if (document.hidden) state.hiddenDuringRun = true;
    };
    document.addEventListener('visibilitychange', onVis);
    const update = () => setRun({ ...state, items: state.items.map((i) => ({ ...i })) });

    for (const item of items) {
      if (ac.signal.aborted) {
        item.status = 'canceled';
        continue;
      }
      const info = usable.find((f) => f.id === item.id)!;
      const plan = plans.get(info.id)!;
      item.status = 'run';
      update();
      let last = 0;
      try {
        item.result = await runJob({
          info,
          plan,
          signal: ac.signal,
          onProgress: (p) => {
            item.progress = p.value;
            item.stage = p.stage;
            const now = performance.now();
            if (now - last > 150 || p.value >= 1) {
              last = now;
              update();
            }
          },
        });
        item.status = 'done';
        item.progress = 1;
      } catch (e) {
        if (e instanceof CanceledError || ac.signal.aborted) item.status = 'canceled';
        else {
          console.error(e);
          item.status = 'error';
          item.error = e instanceof Error ? e.message : String(e);
        }
      }
      update();
    }
    state.finished = true;
    update();
    release();
    document.removeEventListener('visibilitychange', onVis);
    abortRef.current = null;
  }, [usable, run, plans]);

  const cancel = () => abortRef.current?.abort();

  const saveAll = useCallback(async () => {
    const out = results.map((r) => r.blob as File);
    if (!out.length) return;
    const r = await shareFiles(out);
    if (r === 'downloaded') toast(t('save.downloaded'));
  }, [results, toast, t]);

  const busy = !!run && !run.finished;

  // ---------- ปุ่มบนแถบด้านบน ----------
  useEffect(() => {
    setToolbar({
      canUndo: hist.canUndo && !busy,
      onUndo: hist.undo,
      undoHint: t('nav.undo.hint'),
      exportLabel: results.length ? t('nav.export') : t('compress.startShort'),
      exportHint: results.length ? t('save.hint') : t('compress.start.hint'),
      onExport: results.length ? () => (showRun ? saveAll() : setShowRun(true)) : start,
      exportDisabled: busy || (!results.length && !usable.length),
    });
  }, [setToolbar, hist.canUndo, hist.undo, busy, results.length, usable.length, start, saveAll, showRun, t]);
  useEffect(() => () => setToolbar(null), [setToolbar]);

  // เวลาที่เหลือโดยประมาณ
  useEffect(() => {
    if (!busy) return;
    const id = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, [busy]);

  const beginner = mode === 'beginner';

  return (
    <div className={`compress ${files.length ? 'has-files' : ''}`}>
      <input
        ref={inputRef}
        type="file"
        multiple
        accept={ACCEPT}
        className="sr-only"
        onChange={(e) => {
          if (e.target.files) addFiles(e.target.files);
          e.target.value = '';
        }}
      />

      <section className="col-left">
        <div className="section-title">
          <span className="step-no">1</span> {t('compress.step1')}
        </div>
        {files.length === 0 ? (
          <button
            className={`drop ${over ? 'over' : ''}`}
            onClick={() => inputRef.current?.click()}
            onDragOver={(e) => {
              e.preventDefault();
              setOver(true);
            }}
            onDragLeave={() => setOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setOver(false);
              addFiles(e.dataTransfer.files);
            }}
          >
            <span className="big-ico">
              <Icon name="plus" size={38} stroke={2.4} />
            </span>
            <h3>{probing ? t('compress.reading') : t('compress.pick')}</h3>
            <p>{t('compress.pick.sub')}</p>
            <p className="small">{t('compress.pick.formats')}</p>
          </button>
        ) : (
          <div
            className="files"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              addFiles(e.dataTransfer.files);
            }}
          >
            {files.map((f) => (
              <FileRow key={f.id} info={f} plan={plans.get(f.id)} onRemove={() => removeFile(f.id)} disabled={busy} />
            ))}
            {probing > 0 && (
              <div className="file">
                <div className="thumb">
                  <Icon name="refresh" />
                </div>
                <div className="file-body muted">{t('compress.reading')}</div>
              </div>
            )}
            <button className="btn block" onClick={() => inputRef.current?.click()} disabled={busy}>
              <Icon name="plus" /> {t('compress.addMore')}
            </button>
          </div>
        )}
      </section>

      {files.length > 0 && (
        <section className="col-right">
          <div className="section-title">
            <span className="step-no">2</span> {t('compress.step2')}
          </div>
          <OptionsPanel files={files} preset={preset} custom={custom} onPreset={choosePreset} onCustom={updateCustom} />

          <div className="card panel" style={{ marginTop: 14 }}>
            <div className="summary" style={{ borderTop: 0, marginTop: 0, paddingTop: 0 }}>
              <span className="muted">{t('compress.total', { n: usable.length })}</span>
              <span>
                <span className="muted">{formatBytes(totals.before, lang)} → </span>
                <span className="big-num">≈ {formatBytes(totals.after, lang)}</span>
              </span>
            </div>
            <button className="btn primary big block go" onClick={start} disabled={busy || !usable.length}>
              <Icon name="zap" /> {t('compress.start')}
            </button>
            {beginner && <p className="small muted" style={{ margin: '10px 0 0', textAlign: 'center' }}>{t('compress.start.hint')}</p>}
            {results.length > 0 && !showRun && (
              <button className="btn block" style={{ marginTop: 10 }} onClick={() => setShowRun(true)}>
                <Icon name="check" /> {t('result.show', { n: results.length })}
              </button>
            )}
          </div>
        </section>
      )}

      {run && showRun && (
        <RunSheet
          run={run}
          files={files}
          warnBigger={preset !== 'convert'}
          onCancel={cancel}
          onClose={() => setShowRun(false)}
          onSaveAll={saveAll}
          onNew={() => {
            setShowRun(false);
            setRun(null);
            hist.set((s) => ({ ...s, files: [] }));
          }}
        />
      )}
    </div>
  );
}

function FileRow({ info, plan, onRemove, disabled }: { info: MediaInfo; plan?: Plan; onRemove: () => void; disabled: boolean }) {
  const { t, lang } = useSettings();
  const kindIcon = info.kind === 'video' ? 'video' : info.kind === 'audio' ? 'music' : 'image';
  const meta: string[] = [];
  meta.push(info.ext.toUpperCase() || info.kind);
  meta.push(formatBytes(info.size, lang));
  if (info.width && info.height) meta.push(`${info.width}×${info.height}`);
  if (info.duration) meta.push(formatDuration(info.duration));
  const up = plan ? plan.estimate >= info.size * 0.98 && plan.kind !== 'image' && !('copy' in plan && plan.copy) : false;
  const outLabel = plan ? describePlan(plan, t) : '';
  return (
    <div className="file">
      <div className="thumb" style={info.thumbUrl ? { backgroundImage: `url(${info.thumbUrl})` } : undefined}>
        {!info.thumbUrl && <Icon name={kindIcon} size={28} />}
      </div>
      <div className="file-body">
        <div className="file-name">{info.name}</div>
        <div className="file-meta">
          {meta.map((m) => (
            <span key={m}>{m}</span>
          ))}
        </div>
        {info.error ? (
          <div className="warns">{t(info.error as DictKey)}</div>
        ) : (
          plan && (
            <>
              <div className="arrow-size">
                <span className="muted">→ {outLabel} · </span>
                <span className={`to ${up ? 'up' : ''}`}>≈ {formatBytes(plan.estimate, lang)}</span>
              </div>
              {!info.fastReadable && <div className="warns">{t('warn.compatEngine')}</div>}
              {plan.warn?.map((w) => (
                <div className="warns" key={w}>
                  {t(w as DictKey)}
                </div>
              ))}
            </>
          )
        )}
      </div>
      <button className="btn ghost icon-only danger" onClick={onRemove} disabled={disabled} aria-label={t('compress.remove')} title={t('compress.remove')}>
        <Icon name="trash" />
      </button>
    </div>
  );
}

function describePlan(p: Plan, t: (k: DictKey, v?: Record<string, string | number>) => string) {
  switch (p.kind) {
    case 'video':
      if (p.copy) return `${p.target.toUpperCase()} · ${t('plan.sameQuality')}`;
      return `${p.target.toUpperCase()} · ${p.width && p.height ? `${Math.min(p.width, p.height)}p` : p.maxShort ? `≤${p.maxShort}p` : t('plan.sameSize')}${p.removeAudio ? ' · ' + t('plan.noAudio') : ''}`;
    case 'audio':
      return `${p.target.toUpperCase()}${p.copy || p.target === 'wav' || p.target === 'flac' ? '' : ` · ${Math.round(p.bitrate / 1000)} kbps`}`;
    case 'gif':
      return `GIF · ${p.width}px · ${p.fps} fps`;
    case 'image':
      return `${p.target.toUpperCase()} · ${p.width}×${p.height}`;
  }
}

function RunSheet({
  run,
  files,
  warnBigger,
  onCancel,
  onClose,
  onSaveAll,
  onNew,
}: {
  run: RunState;
  files: MediaInfo[];
  warnBigger: boolean;
  onCancel: () => void;
  onClose: () => void;
  onSaveAll: () => void;
  onNew: () => void;
}) {
  const { t, lang } = useSettings();
  const byId = new Map(files.map((f) => [f.id, f]));
  const weights = run.items.map((i) => Math.max(1, byId.get(i.id)?.size ?? 1));
  const totalW = weights.reduce((a, b) => a + b, 0);
  const overall = run.items.reduce((acc, it, idx) => acc + (it.status === 'done' || it.status === 'error' || it.status === 'canceled' ? 1 : it.progress) * weights[idx], 0) / totalW;
  const elapsed = (performance.now() - run.startedAt) / 1000;
  const eta = overall > 0.03 ? (elapsed * (1 - overall)) / overall : NaN;
  const current = run.items.find((i) => i.status === 'run');
  const currentIdx = current ? run.items.indexOf(current) : -1;
  const done = run.items.filter((i) => i.status === 'done');
  const failed = run.items.filter((i) => i.status === 'error');
  const canceled = run.items.some((i) => i.status === 'canceled');

  useEffect(() => {
    if (!run.finished) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [run.finished, onClose]);

  if (!run.finished) {
    const info = current ? byId.get(current.id) : undefined;
    return (
      <div className="overlay">
        <div className="sheet" role="dialog" aria-modal="true" aria-live="polite">
          <h2>{t('run.working')}</h2>
          <p className="muted" style={{ margin: 0 }}>
            {info ? t('run.file', { i: currentIdx + 1, n: run.items.length, name: info.name }) : t('run.preparing')}
          </p>
          <div className="bar">
            <i style={{ width: `${Math.round(overall * 100)}%` }} />
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
            <span className="pct">{Math.round(overall * 100)}%</span>
            <span className="muted">{isFinite(eta) ? t('run.eta', { t: formatDuration(eta) }) : t('run.estimating')}</span>
          </div>
          {current?.stage === 'loading-engine' && (
            <div className="tip">
              <Icon name="download" />
              <div>{t('run.loadingEngine')}</div>
            </div>
          )}
          <div className="tip warn">
            <Icon name="alert" />
            <div>{t('run.dontLeave')}</div>
          </div>
          <button className="btn big block danger" style={{ marginTop: 18 }} onClick={onCancel}>
            <Icon name="stop" /> {t('run.cancel')}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="overlay" onClick={onClose}>
      <div className="sheet" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
          <h2>{done.length ? t('result.title', { n: done.length }) : canceled ? t('result.canceled') : t('result.failed')}</h2>
          <button className="btn ghost icon-only" onClick={onClose} aria-label={t('common.close')}>
            <Icon name="x" />
          </button>
        </div>
        {run.hiddenDuringRun && failed.length > 0 && (
          <div className="tip warn">
            <Icon name="alert" />
            <div>{t('run.wasHidden')}</div>
          </div>
        )}
        <div className="results">
          {run.items.map((it) => {
            const info = byId.get(it.id);
            if (!info) return null;
            return <ResultRow key={it.id} item={it} info={info} lang={lang} warnBigger={warnBigger} />;
          })}
        </div>
        {done.length > 0 && (
          <div className="save-bar">
            <button className="btn primary big" onClick={onSaveAll}>
              <Icon name="share" /> {done.length > 1 ? t('save.all', { n: done.length }) : t('save.one')}
            </button>
          </div>
        )}
        <p className="small muted" style={{ margin: '10px 0 0' }}>
          {t('save.hint')}
        </p>
        <div className="save-bar">
          <button className="btn" onClick={onClose}>
            <Icon name="sliders" /> {t('result.tweak')}
          </button>
          <button className="btn" onClick={onNew}>
            <Icon name="plus" /> {t('result.new')}
          </button>
        </div>
      </div>
    </div>
  );
}

function ResultRow({ item, info, lang, warnBigger }: { item: RunItem; info: MediaInfo; lang: 'th' | 'en'; warnBigger: boolean }) {
  const { t } = useSettings();
  const [preview, setPreview] = useState<string | null>(null);
  useEffect(() => () => {
    if (preview) URL.revokeObjectURL(preview);
  }, [preview]);
  const r = item.result;
  const saved = r ? 1 - r.blob.size / info.size : 0;
  return (
    <div className="card" style={{ padding: 12, boxShadow: 'none' }}>
      <div className="file-name">{r?.name ?? info.name}</div>
      {item.status === 'done' && r && (
        <>
          <div className="arrow-size">
            <span className="muted">{formatBytes(info.size, lang)} → </span>
            <span className={`to ${r.biggerThanOriginal && warnBigger ? 'up' : ''}`}>{formatBytes(r.blob.size, lang)}</span>
            <span className="muted">
              {' '}
              · {saved > 0.005 ? t('result.smaller', { p: Math.round(saved * 100) }) : warnBigger ? t('result.notSmaller') : t('result.converted')}
            </span>
          </div>
          {r.biggerThanOriginal && warnBigger && <div className="warns">{t('result.biggerTip')}</div>}
          {r.engine === 'compat' && <div className="small muted">{t('result.usedCompat')}</div>}
          <div className="result-actions" style={{ marginTop: 8 }}>
            <button className="btn" onClick={() => setPreview((p) => p ?? URL.createObjectURL(r.blob))}>
              <Icon name="play" size={18} /> {t('result.preview')}
            </button>
            <button className="btn" onClick={() => shareFiles([r.blob as File])}>
              <Icon name="share" size={18} /> {t('save.one')}
            </button>
            <button className="btn ghost" onClick={() => download(r.blob as File)}>
              <Icon name="download" size={18} /> {t('save.download')}
            </button>
          </div>
          {preview &&
            (r.blob.type.startsWith('image/') ? (
              <img className="preview" src={preview} alt="" />
            ) : r.blob.type.startsWith('audio/') ? (
              <audio src={preview} controls style={{ width: '100%', marginTop: 10 }} />
            ) : (
              <video className="preview" src={preview} controls playsInline />
            ))}
        </>
      )}
      {item.status === 'error' && <div className="warns">{t('result.error')}</div>}
      {item.status === 'canceled' && <div className="small muted">{t('result.itemCanceled')}</div>}
    </div>
  );
}

