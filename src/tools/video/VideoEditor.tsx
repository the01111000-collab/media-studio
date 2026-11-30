import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useSettings } from '../../settings';
import { useToast, useToolbar } from '../../App';
import { Icon } from '../../components/Icon';
import { useHistory } from '../../hooks/useHistory';
import { formatBytes, formatDuration, download } from '../../media/save';
import {
  addClips,
  addMusic,
  addText,
  aspectRatio,
  clipAt,
  duplicateItem,
  importSrt,
  layout,
  moveClip,
  newProject,
  removeItem,
  separateAudio,
  splitAt,
  toSrt,
  totalDuration,
  trimTo,
  updateAudio,
  updateClip,
  updateText,
  type Project,
  type TextStyle,
} from './model';
import { fileToAsset, loadAsset, makeVideoThumbs, releaseAsset, type LoadedAsset } from './assets';
import { deleteProject, getProject, listProjects, loadAssets, requestPersist, saveAsset, saveProject, storageEstimate } from './db';
import { PreviewEngine } from './preview';
import { Timeline } from './Timeline';
import { ActionBar, AspectPicker, TextEditor, VolumeRow, describeSelection, type Action } from './Inspector';
import { ExportSheet } from './ExportSheet';
import { ensureFonts } from './render';

export function VideoTool({ projectId }: { projectId?: string }) {
  return projectId ? <Editor key={projectId} id={projectId} /> : <ProjectList />;
}

// ======================= รายการงานที่บันทึกไว้ =======================

function ProjectList() {
  const { t, lang } = useSettings();
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [usage, setUsage] = useState<{ used: number; quota: number } | null>(null);

  const refresh = useCallback(async () => {
    setProjects(await listProjects());
    setUsage(await storageEstimate());
  }, []);
  useEffect(() => {
    refresh();
  }, [refresh]);

  const create = async () => {
    const d = new Date();
    const name = `${t('ve.newName')} ${d.toLocaleDateString(lang === 'th' ? 'th-TH' : 'en-GB', { day: 'numeric', month: 'short' })} ${d.toLocaleTimeString(lang === 'th' ? 'th-TH' : 'en-GB', { hour: '2-digit', minute: '2-digit' })}`;
    const p = newProject(name);
    await saveProject(p);
    requestPersist();
    location.hash = `/video/${p.id}`;
  };

  return (
    <>
      <div className="hello">
        <h2>{t('ve.list.title')}</h2>
        <p>{t('ve.list.sub')}</p>
      </div>
      <button className="btn primary big" onClick={create}>
        <Icon name="plus" /> {t('ve.list.new')}
      </button>
      {projects && projects.length > 0 && (
        <>
          <div className="section-title" style={{ marginTop: 24 }}>
            {t('ve.list.saved')}
          </div>
          <div className="tools">
            {projects.map((p) => (
              <div key={p.id} className="tool" style={{ cursor: 'default' }}>
                <a className="tool-ico proj-thumb" href={`#/video/${p.id}`} style={p.thumb ? { backgroundImage: `url(${p.thumb})` } : undefined} aria-label={p.name}>
                  {!p.thumb && <Icon name="video" size={28} />}
                </a>
                <span style={{ flex: 1, minWidth: 0 }}>
                  <h3 style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.name}</h3>
                  <p>
                    {formatDuration(totalDuration(p))} · {t('ve.list.edited')} {new Date(p.updated).toLocaleString(lang === 'th' ? 'th-TH' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short' })}
                  </p>
                  <span className="result-actions" style={{ marginTop: 10 }}>
                    <a className="btn primary" href={`#/video/${p.id}`} style={{ textDecoration: 'none' }}>
                      <Icon name="play" size={18} /> {t('ve.list.open')}
                    </a>
                    <button
                      className="btn ghost"
                      onClick={async () => {
                        const name = prompt(t('ve.list.renamePrompt'), p.name);
                        if (name && name.trim()) {
                          await saveProject({ ...p, name: name.trim() });
                          refresh();
                        }
                      }}
                    >
                      <Icon name="edit" size={18} /> {t('ve.list.rename')}
                    </button>
                    <button
                      className="btn ghost danger"
                      onClick={async () => {
                        if (confirm(t('ve.list.deleteConfirm', { name: p.name }))) {
                          await deleteProject(p.id);
                          refresh();
                        }
                      }}
                    >
                      <Icon name="trash" size={18} /> {t('ve.list.delete')}
                    </button>
                  </span>
                </span>
              </div>
            ))}
          </div>
        </>
      )}
      {usage && usage.quota > 0 && (
        <div className="tip">
          <Icon name="drive" />
          <div>{t('ve.list.storage', { used: formatBytes(usage.used, lang), quota: formatBytes(usage.quota, lang) })}</div>
        </div>
      )}
    </>
  );
}

// ======================= หน้าตัดต่อ =======================

const EMPTY = newProject('');

function Editor({ id }: { id: string }) {
  const { t, mode } = useSettings();
  const toast = useToast();
  const setToolbar = useToolbar();
  const hist = useHistory<Project>(EMPTY);
  const p = hist.state;
  const [loaded, setLoaded] = useState<'loading' | 'ok' | 'missing'>('loading');
  const assetsRef = useRef(new Map<string, LoadedAsset>());
  const [assetsVersion, setAssetsVersion] = useState(0);
  const bump = useCallback(() => setAssetsVersion((n) => n + 1), []);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [pps, setPps] = useState(40);
  const [panel, setPanel] = useState<'none' | 'aspect'>('none');
  const [busy, setBusy] = useState(0);
  const [showExport, setShowExport] = useState(false);
  const engineRef = useRef<PreviewEngine | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const timeTextRef = useRef<HTMLElement>(null);
  const followRef = useRef<((t: number) => void) | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const mediaInput = useRef<HTMLInputElement>(null);
  const musicInput = useRef<HTMLInputElement>(null);
  const srtInput = useRef<HTMLInputElement>(null);
  const textDrag = useRef<{ id: string; dx: number; dy: number } | null>(null);
  const beginner = mode === 'beginner';
  const total = totalDuration(p);

  // ---------- โหลดงาน ----------
  useEffect(() => {
    let alive = true;
    (async () => {
      const proj = await getProject(id);
      if (!alive) return;
      if (!proj) {
        setLoaded('missing');
        return;
      }
      const stored = await loadAssets(id).catch(() => []);
      for (const s of stored) {
        const la = await loadAsset(s.meta, s.file);
        assetsRef.current.set(s.meta.id, la);
      }
      if (!alive) return;
      hist.reset(proj);
      bump();
      setLoaded('ok');
      const missing = [...proj.clips.map((c) => c.assetId), ...proj.audio.map((a) => a.assetId)].some((aid) => !assetsRef.current.has(aid));
      if (missing) toast(t('ve.missingFiles'));
      const total0 = totalDuration(proj);
      setPps(total0 > 0 ? Math.max(8, Math.min(120, 600 / total0)) : 40);
      for (const la of assetsRef.current.values()) makeVideoThumbs(la, bump);
      ensureFonts().then(() => engineRef.current?.redraw());
    })();
    const assets = assetsRef.current;
    return () => {
      alive = false;
      for (const la of assets.values()) releaseAsset(la);
      assets.clear();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  // ---------- ตัวเล่นตัวอย่าง ----------
  useEffect(() => {
    if (loaded !== 'ok' || !canvasRef.current || !frameRef.current) return;
    const eng = new PreviewEngine(canvasRef.current, frameRef.current);
    engineRef.current = eng;
    let lastState = 0;
    eng.onTime = (tt, pl) => {
      // ระหว่างเล่น: อัปเดตแค่ตัวเลขเวลาและตำแหน่งไทม์ไลน์ (เบาเครื่อง) วาดส่วนอื่นใหม่เป็นระยะ
      if (timeTextRef.current) timeTextRef.current.textContent = formatTime(tt);
      followRef.current?.(tt);
      const now = performance.now();
      if (!pl) {
        setTime(tt);
        setPlaying(false);
      } else if (now - lastState > 500) {
        lastState = now;
        setTime(tt);
        setPlaying(true);
      }
    };
    eng.setAssets(assetsRef.current);
    eng.setProject(hist.get());
    return () => {
      eng.destroy();
      engineRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded]);

  useEffect(() => {
    engineRef.current?.setAssets(assetsRef.current);
  }, [assetsVersion]);

  useEffect(() => {
    engineRef.current?.setProject(p);
    if (time > total) setTime(total);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p]);

  useEffect(() => {
    const eng = engineRef.current;
    if (eng) {
      eng.highlightTextId = selectedId ?? undefined;
      eng.redraw();
    }
  }, [selectedId]);

  // ขนาดภาพตัวอย่างตามพื้นที่จอ
  useLayoutEffect(() => {
    const stage = stageRef.current;
    const canvas = canvasRef.current;
    if (!stage || !canvas) return;
    const fit = () => {
      const r = aspectRatio(p.aspect);
      const sw = stage.clientWidth - 32;
      const sh = stage.clientHeight - 20;
      let w = sw;
      let h = w / r;
      if (h > sh) {
        h = sh;
        w = h * r;
      }
      const frame = frameRef.current;
      if (frame) {
        frame.style.width = `${Math.floor(w)}px`;
        frame.style.height = `${Math.floor(h)}px`;
      }
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const scale = Math.min(dpr, 1280 / Math.max(w, h));
      engineRef.current?.setSize(Math.max(2, Math.round(w * scale)), Math.max(2, Math.round(h * scale)));
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(stage);
    return () => ro.disconnect();
  }, [p.aspect, loaded]);

  // ---------- บันทึกอัตโนมัติ ----------
  const [saved, setSaved] = useState(true);
  useEffect(() => {
    if (loaded !== 'ok') return;
    setSaved(false);
    const h = setTimeout(async () => {
      const first = p.clips[0] && assetsRef.current.get(p.clips[0].assetId);
      let thumb = p.thumb;
      const turl = first?.thumbs[0]?.url;
      if (turl && !thumb) thumb = await urlToDataUrl(turl);
      try {
        await saveProject({ ...p, thumb, updated: Date.now() });
        setSaved(true);
      } catch {
        /* ignore */
      }
    }, 600);
    return () => clearTimeout(h);
  }, [p, loaded, assetsVersion]);

  // ---------- เพิ่มไฟล์ ----------
  const addFiles = async (files: File[], as: 'media' | 'music') => {
    if (!files.length) return;
    setBusy((n) => n + 1);
    let warnedStorage = false;
    const added: LoadedAsset[] = [];
    try {
      for (const f of files) {
        const meta = await fileToAsset(f);
        if (!meta) {
          toast(t('err.cannotRead') + ` (${f.name})`);
          continue;
        }
        try {
          await saveAsset(id, meta, f);
        } catch {
          if (!warnedStorage) toast(t('ve.storageFull'));
          warnedStorage = true;
        }
        const la = await loadAsset(meta, f);
        assetsRef.current.set(meta.id, la);
        added.push(la);
        makeVideoThumbs(la, bump);
      }
      bump();
      if (!added.length) return;
      const startAt = time >= total - 0.05 ? 0 : time;
      hist.set((prev) => {
        let next = prev;
        if (as === 'music') {
          for (const la of added) if (la.meta.hasAudio) next = addMusic(next, la.meta, startAt);
        } else {
          next = addClips(next, added.map((a) => a.meta).filter((m) => m.kind !== 'audio'));
          for (const la of added) if (la.meta.kind === 'audio') next = addMusic(next, la.meta, startAt);
        }
        return next;
      });
      const newTotal = totalDuration(hist.get());
      if (newTotal > 0) setPps((cur) => (total === 0 ? Math.max(8, Math.min(120, 600 / newTotal)) : cur));
      requestPersist();
    } finally {
      setBusy((n) => n - 1);
    }
  };

  // ---------- ควบคุมการเล่น ----------
  const seek = useCallback((tt: number) => {
    engineRef.current?.seek(tt);
    setTime(tt);
  }, []);
  const togglePlay = useCallback(() => {
    const eng = engineRef.current;
    if (!eng) return;
    if (eng.playing) eng.pause();
    else {
      eng.play();
      setPlaying(true);
    }
  }, []);
  const stopForScrub = useCallback(() => {
    if (engineRef.current?.playing) engineRef.current.pause();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement).tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.code === 'Space') {
        e.preventDefault();
        togglePlay();
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && selectedId) {
        hist.set((x) => removeItem(x, selectedId));
        setSelectedId(null);
      } else if ((e.metaKey || e.ctrlKey) && e.key === 'z') {
        e.preventDefault();
        hist.undo();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [togglePlay, selectedId, hist]);

  // ---------- แถบด้านบน ----------
  useEffect(() => {
    setToolbar({
      canUndo: hist.canUndo,
      onUndo: hist.undo,
      exportLabel: t('ve.exportBtn'),
      exportHint: t('ve.exportHint'),
      onExport: () => {
        engineRef.current?.pause();
        setShowExport(true);
      },
      exportDisabled: total <= 0,
    });
  }, [setToolbar, hist.canUndo, hist.undo, total, t]);
  useEffect(() => () => setToolbar(null), [setToolbar]);

  // ---------- ลากข้อความบนภาพตัวอย่าง ----------
  const toCanvas = (e: React.PointerEvent) => {
    const c = canvasRef.current!;
    const r = c.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * c.width, y: ((e.clientY - r.top) / r.height) * c.height, W: c.width, H: c.height };
  };
  const onStageDown = (e: React.PointerEvent) => {
    const eng = engineRef.current;
    if (!eng || eng.playing) return;
    const { x, y, W, H } = toCanvas(e);
    const hit = [...eng.textBoxes].reverse().find((b) => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h);
    if (!hit) return;
    const item = p.texts.find((tx) => tx.id === hit.id);
    if (!item) return;
    setSelectedId(hit.id);
    hist.checkpoint();
    textDrag.current = { id: hit.id, dx: item.x - x / W, dy: item.y - y / H };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onStageMove = (e: React.PointerEvent) => {
    const d = textDrag.current;
    if (!d) return;
    const { x, y, W, H } = toCanvas(e);
    const nx = Math.max(0.02, Math.min(0.98, x / W + d.dx));
    const ny = Math.max(0.02, Math.min(0.98, y / H + d.dy));
    hist.set((prev) => updateText(prev, d.id, { x: nx, y: ny }), false);
  };
  const onStageUp = () => (textDrag.current = null);

  // ---------- ปุ่มคำสั่ง ----------
  const sel = describeSelection(p, selectedId, assetsRef.current);
  const selClip = p.clips.find((c) => c.id === selectedId);
  const selText = p.texts.find((x) => x.id === selectedId);
  const selAudio = p.audio.find((x) => x.id === selectedId);
  const selAsset = selClip ? assetsRef.current.get(selClip.assetId) : undefined;
  const clipUnderHead = clipAt(p, time);

  const doSplit = () => {
    const r = splitAt(p, time, selectedId ?? undefined);
    if (r.project === p) {
      toast(t('ve.splitHint'));
      return;
    }
    hist.set(r.project);
  };

  const addTextItem = (style: TextStyle) => {
    if (total <= 0) {
      toast(t('ve.addMediaFirst'));
      return;
    }
    const r = addText(p, style, style === 'subtitle' ? t('ve.text.defaultSub') : t('ve.text.default'), time, style === 'subtitle' ? 2.5 : 3);
    hist.set(r.project);
    setSelectedId(r.newId);
    engineRef.current?.pause();
  };

  let actions: Action[] = [];
  let help = '';
  if (sel === 'none') {
    help = total > 0 ? t('ve.help.none') : t('ve.help.empty');
    actions = [
      { icon: 'plus', label: 've.add.media', onClick: () => mediaInput.current?.click() },
      { icon: 'text', label: 've.add.text', onClick: () => addTextItem('title') },
      { icon: 'cc', label: 've.add.sub', onClick: () => addTextItem('subtitle') },
      { icon: 'music', label: 've.add.music', onClick: () => musicInput.current?.click() },
      { icon: 'split', label: 've.split', onClick: doSplit, disabled: !clipUnderHead },
      { icon: 'aspect', label: 've.aspect', onClick: () => setPanel(panel === 'aspect' ? 'none' : 'aspect'), active: panel === 'aspect' },
      { icon: 'download', label: 've.importSrt', onClick: () => srtInput.current?.click() },
    ];
    if (mode === 'pro')
      actions.push({
        icon: 'share',
        label: 've.exportSrt',
        disabled: !p.texts.length,
        onClick: () => download(new File([toSrt(p.texts)], `${p.name || 'subtitles'}.srt`, { type: 'application/x-subrip' })),
      });
  } else if (sel === 'video' || sel === 'image') {
    const c = selClip!;
    const idx = p.clips.indexOf(c);
    const item = layout(p)[idx];
    const headInside = time > item.start + 0.05 && time < item.end - 0.05;
    help = sel === 'video' ? t('ve.help.video') : t('ve.help.image');
    actions = [
      { icon: 'split', label: 've.split', onClick: doSplit, disabled: !headInside },
      { icon: 'trimStart', label: 've.trimStart', hint: 've.trimStart.hint', onClick: () => hist.set(trimTo(p, c.id, time, 'start')), disabled: !headInside },
      { icon: 'trimEnd', label: 've.trimEnd', hint: 've.trimEnd.hint', onClick: () => hist.set(trimTo(p, c.id, time, 'end')), disabled: !headInside },
      { icon: 'left', label: 've.moveLeft', onClick: () => hist.set(moveClip(p, c.id, idx - 1)), disabled: idx === 0 },
      { icon: 'right', label: 've.moveRight', onClick: () => hist.set(moveClip(p, c.id, idx + 1)), disabled: idx === p.clips.length - 1 },
    ];
    if (sel === 'image') {
      actions.push(
        { icon: 'minus', label: 've.shorter', onClick: () => hist.set(updateClip(p, c.id, { out: Math.max(0.5, c.out - 0.5) })) },
        { icon: 'plus', label: 've.longer', onClick: () => hist.set(updateClip(p, c.id, { out: c.out + 0.5 })) },
      );
    } else {
      actions.push(
        {
          icon: 'music',
          label: 've.separateAudio',
          hint: 've.separateAudio.hint',
          disabled: !selAsset?.meta.hasAudio || c.muted,
          onClick: () => {
            const r = separateAudio(p, c.id);
            hist.set(r.project);
            toast(t('ve.separated'));
          },
        },
        { icon: c.muted ? 'volume' : 'mute', label: c.muted ? 've.unmute' : 've.mute', onClick: () => hist.set(updateClip(p, c.id, { muted: !c.muted })), disabled: !selAsset?.meta.hasAudio },
      );
    }
    actions.push(
      { icon: c.fit === 'contain' ? 'expand' : 'shrink', label: c.fit === 'contain' ? 've.fit.cover' : 've.fit.contain', onClick: () => hist.set(updateClip(p, c.id, { fit: c.fit === 'contain' ? 'cover' : 'contain' })) },
      {
        icon: 'copy',
        label: 've.duplicate',
        onClick: () => {
          const r = duplicateItem(p, c.id);
          hist.set(r.project);
          setSelectedId(r.newId ?? null);
        },
      },
      {
        icon: 'trash',
        label: 've.delete',
        danger: true,
        onClick: () => {
          hist.set(removeItem(p, c.id));
          setSelectedId(null);
        },
      },
    );
  } else if (sel === 'text') {
    const x = selText!;
    help = t('ve.help.text');
    actions = [
      { icon: 'trimStart', label: 've.startHere', onClick: () => hist.set(trimTo(p, x.id, time, 'start')) },
      { icon: 'trimEnd', label: 've.endHere', onClick: () => hist.set(trimTo(p, x.id, time, 'end')) },
      { icon: 'split', label: 've.split', onClick: doSplit, disabled: !(time > x.start && time < x.end) },
      {
        icon: 'copy',
        label: 've.duplicate',
        onClick: () => {
          const r = duplicateItem(p, x.id);
          hist.set(r.project);
          setSelectedId(r.newId ?? null);
        },
      },
      {
        icon: 'trash',
        label: 've.delete',
        danger: true,
        onClick: () => {
          hist.set(removeItem(p, x.id));
          setSelectedId(null);
        },
      },
    ];
  } else if (sel === 'audio') {
    const a = selAudio!;
    const inside = time > a.start + 0.05 && time < a.start + (a.out - a.in) - 0.05;
    help = t('ve.help.audio');
    actions = [
      { icon: 'split', label: 've.split', onClick: doSplit, disabled: !inside },
      { icon: 'trimStart', label: 've.trimStart', onClick: () => hist.set(trimTo(p, a.id, time, 'start')), disabled: !inside },
      { icon: 'trimEnd', label: 've.trimEnd', onClick: () => hist.set(trimTo(p, a.id, time, 'end')), disabled: !inside },
      { icon: 'target', label: 've.moveHere', onClick: () => hist.set(updateAudio(p, a.id, { start: time })) },
      {
        icon: 'copy',
        label: 've.duplicate',
        onClick: () => {
          const r = duplicateItem(p, a.id);
          hist.set(r.project);
          setSelectedId(r.newId ?? null);
        },
      },
      {
        icon: 'trash',
        label: 've.delete',
        danger: true,
        onClick: () => {
          hist.set(removeItem(p, a.id));
          setSelectedId(null);
        },
      },
    ];
  }

  const zoom = useCallback((v: number) => setPps(v), []);
  const timeline = useMemo(
    () => (
      <Timeline
        project={p}
        assets={assetsRef.current}
        assetsVersion={assetsVersion}
        t={time}
        playing={playing}
        pps={pps}
        selectedId={selectedId}
        onSeek={seek}
        onUserScrub={stopForScrub}
        onSelect={(sid) => {
          setSelectedId(sid);
          if (sid) setPanel('none');
        }}
        onZoom={zoom}
        onDragStart={hist.checkpoint}
        onDragChange={(np) => hist.set(np, false)}
        followRef={followRef}
      />
    ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [p, assetsVersion, time, playing, pps, selectedId, seek, stopForScrub, zoom],
  );

  if (loaded === 'missing')
    return (
      <div className="card coming">
        <h2>{t('ve.notFound')}</h2>
        <a className="btn primary big" href="#/video" style={{ textDecoration: 'none' }}>
          {t('ve.list.title')}
        </a>
      </div>
    );

  return (
    <div className={`ve ${beginner ? 'beginner' : 'pro'}`}>
      <input ref={mediaInput} type="file" multiple accept="video/*,image/*,audio/*,.mkv,.mov,.heic" className="sr-only" onChange={(e) => { addFiles(Array.from(e.target.files ?? []), 'media'); e.target.value = ''; }} />
      <input ref={musicInput} type="file" multiple accept="audio/*,video/*,.mp3,.m4a,.wav,.aac,.ogg,.flac" className="sr-only" onChange={(e) => { addFiles(Array.from(e.target.files ?? []), 'music'); e.target.value = ''; }} />
      <input
        ref={srtInput}
        type="file"
        accept=".srt,.vtt,text/plain"
        className="sr-only"
        onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (!f) return;
          const r = importSrt(p, await f.text());
          if (!r.count) toast(t('ve.srt.none'));
          else {
            hist.set(r.project);
            toast(t('ve.srt.done', { n: r.count }));
          }
        }}
      />

      <div className="ve-stage" ref={stageRef} onPointerDown={onStageDown} onPointerMove={onStageMove} onPointerUp={onStageUp} onPointerCancel={onStageUp}>
        <div ref={frameRef} className="ve-frame" style={{ visibility: total > 0 ? 'visible' : 'hidden' }}>
          <canvas ref={canvasRef} className="ve-canvas-overlay" />
        </div>
        {loaded === 'ok' && total <= 0 && (
          <button className="drop ve-empty" onClick={() => mediaInput.current?.click()} disabled={busy > 0}>
            <span className="big-ico">
              <Icon name="plus" size={38} stroke={2.4} />
            </span>
            <h3>{busy ? t('compress.reading') : t('ve.empty.title')}</h3>
            <p>{t('ve.empty.sub')}</p>
          </button>
        )}
        {loaded === 'loading' && <div className="ve-loading">{t('ve.loading')}</div>}
      </div>

      <div className="ve-transport">
        <button className="btn ghost icon-only" onClick={() => seek(0)} aria-label={t('ve.toStart')} title={t('ve.toStart')}>
          <Icon name="skipBack" />
        </button>
        <button className="btn primary icon-only ve-play" onClick={togglePlay} disabled={total <= 0} aria-label={playing ? t('ve.pause') : t('ve.play')}>
          <Icon name={playing ? 'pause' : 'play'} size={26} />
        </button>
        <span className="ve-time">
          <b ref={timeTextRef}>{formatTime(time)}</b> / {formatTime(total)}
        </span>
        <span className="ve-status small muted">{busy ? t('ve.adding') : saved ? t('ve.saved') : t('ve.saving')}</span>
        <button className="btn ghost icon-only" onClick={() => setPps((v) => Math.max(4, v / 1.5))} aria-label={t('ve.zoomOut')} title={t('ve.zoomOut')}>
          <Icon name="minus" />
        </button>
        <button className="btn ghost icon-only" onClick={() => setPps((v) => Math.min(400, v * 1.5))} aria-label={t('ve.zoomIn')} title={t('ve.zoomIn')}>
          <Icon name="plus" />
        </button>
      </div>

      {timeline}

      <div className="ve-bottom">
        <ActionBar actions={actions} help={help} />
        {sel === 'text' && selText && (
          <TextEditor
            item={selText}
            onChange={(patch, record = true) => hist.set((prev) => updateText(prev, selText.id, patch), record)}
          />
        )}
        {sel === 'video' && selClip && selAsset?.meta.hasAudio && !selClip.muted && (
          <VolumeRow value={selClip.volume} onStart={hist.checkpoint} onChange={(v) => hist.set((prev) => updateClip(prev, selClip.id, { volume: v }), false)} />
        )}
        {sel === 'audio' && selAudio && (
          <VolumeRow value={selAudio.volume} onStart={hist.checkpoint} onChange={(v) => hist.set((prev) => updateAudio(prev, selAudio.id, { volume: v }), false)} />
        )}
        {sel === 'none' && panel === 'aspect' && <AspectPicker value={p.aspect} onChange={(a) => hist.set({ ...p, aspect: a })} />}
      </div>

      {showExport && <ExportSheet project={p} assets={assetsRef.current} onClose={() => setShowExport(false)} />}
    </div>
  );
}

function formatTime(s: number) {
  if (!isFinite(s)) return '0:00.0';
  const m = Math.floor(s / 60);
  const sec = s - m * 60;
  return `${m}:${sec.toFixed(1).padStart(4, '0')}`;
}

async function urlToDataUrl(url: string): Promise<string | undefined> {
  try {
    const blob = await (await fetch(url)).blob();
    return await new Promise((res) => {
      const r = new FileReader();
      r.onload = () => res(r.result as string);
      r.onerror = () => res(undefined);
      r.readAsDataURL(blob);
    });
  } catch {
    return undefined;
  }
}
