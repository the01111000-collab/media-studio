import { useEffect, useRef, useState } from 'react';
import { useSettings } from '../../settings';
import { Icon } from '../../components/Icon';
import { formatBytes, formatDuration, keepAwake, shareFiles, download } from '../../media/save';
import { CanceledError } from '../../media/convert';
import { exportProject, estimateExportBytes, type ExportOptions } from './export';
import { outputSize, totalDuration, type Project } from './model';
import type { LoadedAsset } from './assets';

type Phase = { kind: 'setup' } | { kind: 'run'; progress: number; started: number } | { kind: 'done'; file: File; url: string } | { kind: 'error'; message: string };

export function ExportSheet({ project, assets, onClose }: { project: Project; assets: Map<string, LoadedAsset>; onClose: () => void }) {
  const { t, mode, lang } = useSettings();
  const pro = mode === 'pro';
  const [opts, setOpts] = useState<ExportOptions>({ short: 1080, fps: 30, format: 'mp4', quality: 'medium' });
  const [phase, setPhase] = useState<Phase>({ kind: 'setup' });
  const [hidden, setHidden] = useState(false);
  const ac = useRef<AbortController | null>(null);
  const [, tick] = useState(0);

  useEffect(() => {
    if (phase.kind !== 'run') return;
    const id = setInterval(() => tick((n) => n + 1), 1000);
    const vis = () => document.hidden && setHidden(true);
    document.addEventListener('visibilitychange', vis);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', vis);
    };
  }, [phase.kind]);

  useEffect(
    () => () => {
      ac.current?.abort();
      if (phase.kind === 'done') URL.revokeObjectURL(phase.url);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const start = async () => {
    const ctrl = new AbortController();
    ac.current = ctrl;
    setHidden(false);
    const started = performance.now();
    setPhase({ kind: 'run', progress: 0, started });
    const release = await keepAwake();
    let last = 0;
    try {
      const file = await exportProject(
        project,
        assets,
        opts,
        (v) => {
          const now = performance.now();
          if (now - last > 200) {
            last = now;
            setPhase({ kind: 'run', progress: v, started });
          }
        },
        ctrl.signal,
      );
      setPhase({ kind: 'done', file, url: URL.createObjectURL(file) });
    } catch (e) {
      if (e instanceof CanceledError) setPhase({ kind: 'setup' });
      else {
        console.error(e);
        setPhase({ kind: 'error', message: e instanceof Error ? e.message : String(e) });
      }
    } finally {
      release();
      ac.current = null;
    }
  };

  const size = outputSize(project.aspect, opts.short);
  const dur = totalDuration(project);
  const qualities: [number, string][] = [
    [720, t('ve.export.q720')],
    [1080, t('ve.export.q1080')],
    ...(pro
      ? ([
          [1440, '2K (1440p)'],
          [2160, '4K (2160p)'],
        ] as [number, string][])
      : []),
  ];

  return (
    <div className="overlay" onClick={phase.kind === 'run' ? undefined : onClose}>
      <div className="sheet" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        {phase.kind === 'setup' && (
          <>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h2>{t('ve.export.title')}</h2>
              <button className="btn ghost icon-only" onClick={onClose} aria-label={t('common.close')}>
                <Icon name="x" />
              </button>
            </div>
            <p className="muted" style={{ margin: 0 }}>
              {t('ve.export.sub', { d: formatDuration(dur) })}
            </p>
            <div className="field">
              <div className="label">{t('ve.export.quality')}</div>
              <div className="chips">
                {qualities.map(([s, label]) => (
                  <button key={s} className="chip" aria-pressed={opts.short === s} onClick={() => setOpts({ ...opts, short: s })}>
                    {label}
                  </button>
                ))}
              </div>
            </div>
            {pro && (
              <div className="grid-2">
                <div className="field">
                  <label htmlFor="xf">{t('pro.fps')}</label>
                  <select id="xf" value={opts.fps} onChange={(e) => setOpts({ ...opts, fps: +e.target.value })}>
                    {[24, 25, 30, 60].map((f) => (
                      <option key={f} value={f}>
                        {f} fps
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="xfmt">{t('ve.export.format')}</label>
                  <select id="xfmt" value={opts.format} onChange={(e) => setOpts({ ...opts, format: e.target.value as ExportOptions['format'] })}>
                    <option value="mp4">MP4</option>
                    <option value="mov">MOV</option>
                    <option value="webm">WebM</option>
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="xq">{t('pro.quality')}</label>
                  <select id="xq" value={opts.quality} onChange={(e) => setOpts({ ...opts, quality: e.target.value as ExportOptions['quality'] })}>
                    <option value="high">{t('q.high')}</option>
                    <option value="medium">{t('q.medium')}</option>
                    <option value="low">{t('q.low')}</option>
                  </select>
                </div>
              </div>
            )}
            <div className="summary">
              <span className="muted">
                {size.width}×{size.height} · {opts.format.toUpperCase()}
              </span>
              <span className="big-num">≈ {formatBytes(estimateExportBytes(project, opts), lang)}</span>
            </div>
            <button className="btn primary big block go" onClick={start} disabled={dur <= 0}>
              <Icon name="zap" /> {t('ve.export.start')}
            </button>
          </>
        )}

        {phase.kind === 'run' &&
          (() => {
            const elapsed = (performance.now() - phase.started) / 1000;
            const eta = phase.progress > 0.03 ? (elapsed * (1 - phase.progress)) / phase.progress : NaN;
            return (
              <>
                <h2>{t('ve.export.working')}</h2>
                <div className="bar">
                  <i style={{ width: `${Math.round(phase.progress * 100)}%` }} />
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
                  <span className="pct">{Math.round(phase.progress * 100)}%</span>
                  <span className="muted">{isFinite(eta) ? t('run.eta', { t: formatDuration(eta) }) : t('run.estimating')}</span>
                </div>
                <div className="tip warn">
                  <Icon name="alert" />
                  <div>{t('run.dontLeave')}</div>
                </div>
                <button className="btn big block danger" style={{ marginTop: 18 }} onClick={() => ac.current?.abort()}>
                  <Icon name="stop" /> {t('run.cancel')}
                </button>
              </>
            );
          })()}

        {phase.kind === 'done' && (
          <>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h2>{t('ve.export.done')}</h2>
              <button className="btn ghost icon-only" onClick={onClose} aria-label={t('common.close')}>
                <Icon name="x" />
              </button>
            </div>
            <p className="muted" style={{ margin: 0 }}>
              {phase.file.name} · {formatBytes(phase.file.size, lang)}
            </p>
            <video className="preview" src={phase.url} controls playsInline />
            <div className="save-bar">
              <button className="btn primary big" onClick={() => shareFiles([phase.file])}>
                <Icon name="share" /> {t('save.one')}
              </button>
              <button className="btn big" onClick={() => download(phase.file)}>
                <Icon name="download" /> {t('save.download')}
              </button>
            </div>
            <p className="small muted" style={{ margin: '10px 0 0' }}>
              {t('save.hint')}
            </p>
          </>
        )}

        {phase.kind === 'error' && (
          <>
            <h2>{t('result.failed')}</h2>
            {hidden && (
              <div className="tip warn">
                <Icon name="alert" />
                <div>{t('run.wasHidden')}</div>
              </div>
            )}
            <p className="muted">{t('ve.export.error')}</p>
            <div className="save-bar">
              <button className="btn primary big" onClick={() => setPhase({ kind: 'setup' })}>
                <Icon name="refresh" /> {t('ve.export.retry')}
              </button>
              <button className="btn big" onClick={onClose}>
                {t('common.close')}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
