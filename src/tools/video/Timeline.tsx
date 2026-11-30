import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as RPointerEvent } from 'react';
import { layout, totalDuration, MIN_LEN, type Project } from './model';
import { thumbAt, type LoadedAsset } from './assets';
import { Icon } from '../../components/Icon';
import { formatDuration } from '../../media/save';
import { useSettings } from '../../settings';

type DragKind = 'trim-start' | 'trim-end' | 'move';

type Props = {
  project: Project;
  assets: Map<string, LoadedAsset>;
  assetsVersion: number;
  t: number;
  playing: boolean;
  pps: number;
  selectedId: string | null;
  onSeek: (t: number) => void;
  onUserScrub: () => void;
  onSelect: (id: string | null) => void;
  onZoom: (pps: number) => void;
  /** เริ่มลาก: จดสถานะไว้สำหรับปุ่มย้อนกลับ */
  onDragStart: () => void;
  /** ระหว่างลาก: เปลี่ยนงานโดยไม่จดประวัติ */
  onDragChange: (p: Project) => void;
  /** ระหว่างเล่น: เลื่อนไทม์ไลน์ตามเวลาโดยตรง (ไม่ต้องวาดหน้าจอใหม่ทั้งหมด) */
  followRef?: React.MutableRefObject<((t: number) => void) | null>;
};

const TILE = 56;

export function Timeline(props: Props) {
  const { project: p, assets, t, pps, selectedId, onSeek, onSelect, onZoom } = props;
  const { t: tr } = useSettings();
  const scroller = useRef<HTMLDivElement>(null);
  const [pad, setPad] = useState(200);
  const ignoreScroll = useRef<number | null>(null);
  const drag = useRef<{ kind: DragKind; id: string; x0: number; base: Project; area: 'clip' | 'audio' | 'text' } | null>(null);
  const pinch = useRef<{ d0: number; pps0: number } | null>(null);
  const total = totalDuration(p);
  const items = layout(p);
  const ppsRef = useRef(pps);
  ppsRef.current = pps;
  useEffect(() => {
    if (!props.followRef) return;
    props.followRef.current = (tt: number) => {
      const el = scroller.current;
      if (!el || drag.current) return;
      const target = Math.round(tt * ppsRef.current);
      if (Math.abs(el.scrollLeft - target) > 1) {
        ignoreScroll.current = target;
        el.scrollLeft = target;
      }
    };
    return () => {
      if (props.followRef) props.followRef.current = null;
    };
  }, [props.followRef]);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setPad(Math.round(el.clientWidth / 2)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // เลื่อนไทม์ไลน์ตามเวลาปัจจุบัน (เส้นตำแหน่งอยู่กลางจอเสมอ)
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || drag.current) return;
    const target = Math.round(t * pps);
    if (Math.abs(el.scrollLeft - target) > 1) {
      ignoreScroll.current = target;
      el.scrollLeft = target;
    }
  }, [t, pps, pad]);

  const onScroll = () => {
    const el = scroller.current!;
    if (ignoreScroll.current != null && Math.abs(el.scrollLeft - ignoreScroll.current) <= 2) {
      ignoreScroll.current = null;
      return;
    }
    ignoreScroll.current = null;
    props.onUserScrub();
    onSeek(Math.min(total, el.scrollLeft / pps));
  };

  // ซูมด้วยสองนิ้ว
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const dist = (e: TouchEvent) => Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
    const start = (e: TouchEvent) => {
      if (e.touches.length === 2) pinch.current = { d0: dist(e), pps0: pps };
    };
    const move = (e: TouchEvent) => {
      if (pinch.current && e.touches.length === 2) {
        e.preventDefault();
        onZoom(Math.max(4, Math.min(400, pinch.current.pps0 * (dist(e) / pinch.current.d0))));
      }
    };
    const end = () => (pinch.current = null);
    el.addEventListener('touchstart', start, { passive: true });
    el.addEventListener('touchmove', move, { passive: false });
    el.addEventListener('touchend', end);
    return () => {
      el.removeEventListener('touchstart', start);
      el.removeEventListener('touchmove', move);
      el.removeEventListener('touchend', end);
    };
  }, [pps, onZoom]);

  // ---------- ลากจับ (ตัดหัวท้าย / ย้าย) ----------
  const startDrag = (e: RPointerEvent, kind: DragKind, id: string, area: 'clip' | 'audio' | 'text') => {
    e.stopPropagation();
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    drag.current = { kind, id, x0: e.clientX, base: p, area };
    props.onDragStart();
  };

  const onDragMove = (e: RPointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dt = (e.clientX - d.x0) / pps;
    const base = d.base;
    if (d.area === 'clip') {
      const c = base.clips.find((x) => x.id === d.id)!;
      const a = assets.get(c.assetId);
      const maxOut = a?.meta.kind === 'image' ? 3600 : a?.meta.duration ?? c.out;
      if (d.kind === 'trim-start') {
        const nin = Math.max(a?.meta.kind === 'image' ? 0 : 0, Math.min(c.out - MIN_LEN, c.in + dt));
        if (a?.meta.kind === 'image') {
          // รูปภาพ: ลากซ้ายคือเปลี่ยนความยาว
          const len = Math.max(MIN_LEN, c.out - c.in - dt);
          props.onDragChange({ ...base, clips: base.clips.map((x) => (x.id === c.id ? { ...x, in: 0, out: len } : x)) });
        } else props.onDragChange({ ...base, clips: base.clips.map((x) => (x.id === c.id ? { ...x, in: nin } : x)) });
      } else if (d.kind === 'trim-end') {
        const nout = Math.max(c.in + MIN_LEN, Math.min(maxOut, c.out + dt));
        props.onDragChange({ ...base, clips: base.clips.map((x) => (x.id === c.id ? { ...x, out: nout } : x)) });
      } else {
        // ย้ายลำดับคลิป: ดูว่านิ้วอยู่เหนือคลิปไหน
        const baseItems = layout(base);
        const me = baseItems.find((i) => i.clip.id === d.id)!;
        const center = (me.start + me.end) / 2 + dt;
        let to = baseItems.findIndex((i) => center < (i.start + i.end) / 2);
        if (to < 0) to = baseItems.length - 1;
        const from = baseItems.indexOf(me);
        if (to > from) to = Math.max(from, to - 1);
        const clips = [...base.clips];
        const [m] = clips.splice(from, 1);
        clips.splice(to, 0, m);
        props.onDragChange({ ...base, clips });
      }
    } else if (d.area === 'audio') {
      const a = base.audio.find((x) => x.id === d.id)!;
      const asset = assets.get(a.assetId);
      const maxOut = asset?.meta.duration ?? a.out;
      let next = a;
      if (d.kind === 'move') next = { ...a, start: Math.max(0, a.start + dt) };
      else if (d.kind === 'trim-start') {
        const shift = Math.max(-a.in, Math.min(a.out - a.in - MIN_LEN, dt));
        next = { ...a, in: a.in + shift, start: Math.max(0, a.start + shift) };
      } else next = { ...a, out: Math.max(a.in + MIN_LEN, Math.min(maxOut, a.out + dt)) };
      props.onDragChange({ ...base, audio: base.audio.map((x) => (x.id === a.id ? next : x)) });
    } else {
      const x0 = base.texts.find((x) => x.id === d.id)!;
      let next = x0;
      if (d.kind === 'move') {
        const s = Math.max(0, x0.start + dt);
        next = { ...x0, start: s, end: s + (x0.end - x0.start) };
      } else if (d.kind === 'trim-start') next = { ...x0, start: Math.max(0, Math.min(x0.end - MIN_LEN, x0.start + dt)) };
      else next = { ...x0, end: Math.max(x0.start + MIN_LEN, x0.end + dt) };
      props.onDragChange({ ...base, texts: base.texts.map((x) => (x.id === x0.id ? next : x)) });
    }
  };

  const endDrag = () => {
    drag.current = null;
  };

  const handles = (id: string, area: 'clip' | 'audio' | 'text', canMove = true) =>
    selectedId === id && (
      <>
        <span className="tl-handle left" onPointerDown={(e) => startDrag(e, 'trim-start', id, area)} onPointerMove={onDragMove} onPointerUp={endDrag} onPointerCancel={endDrag} aria-label={tr('ve.trimStartDrag')} />
        <span className="tl-handle right" onPointerDown={(e) => startDrag(e, 'trim-end', id, area)} onPointerMove={onDragMove} onPointerUp={endDrag} onPointerCancel={endDrag} aria-label={tr('ve.trimEndDrag')} />
        {canMove && (
          <span className="tl-grip" onPointerDown={(e) => startDrag(e, 'move', id, area)} onPointerMove={onDragMove} onPointerUp={endDrag} onPointerCancel={endDrag} aria-label={tr('ve.moveDrag')}>
            <Icon name="grip" size={18} />
          </span>
        )}
      </>
    );

  // ไม้บรรทัดเวลา
  const step = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600].find((s) => s * pps >= 70) ?? 600;
  const ticks: number[] = [];
  for (let s = 0; s <= total + step; s += step) ticks.push(s);
  const width = pad * 2 + Math.max(total, 0.001) * pps;

  return (
    <div className="timeline">
      <div className="tl-scroll" ref={scroller} onScroll={onScroll} onClick={() => onSelect(null)}>
        <div className="tl-content" style={{ width }}>
          <div className="tl-ruler" style={{ left: pad }}>
            {ticks.map((s) => (
              <span key={s} style={{ left: s * pps }}>
                {formatDuration(s)}
              </span>
            ))}
          </div>

          <div className="tl-track video" style={{ left: pad }}>
            {items.map(({ clip, start }) => {
              const a = assets.get(clip.assetId);
              const w = (clip.out - clip.in) * pps;
              const n = Math.min(120, Math.max(1, Math.ceil(w / TILE)));
              const tw = w / n;
              return (
                <div
                  key={clip.id}
                  className={`tl-item clip ${selectedId === clip.id ? 'sel' : ''} ${a?.meta.kind === 'image' ? 'img' : ''}`}
                  style={{ left: start * pps, width: w }}
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelect(clip.id);
                  }}
                >
                  <div className="tiles">
                    {a &&
                      Array.from({ length: n }, (_, i) => {
                        const url = a.meta.kind === 'image' ? a.thumbs[0]?.url : thumbAt(a.thumbs, clip.in + (i * tw + tw / 2) / pps);
                        return <i key={i} style={{ width: tw, backgroundImage: url ? `url(${url})` : undefined }} />;
                      })}
                  </div>
                  <span className="tl-tag">
                    {clip.muted && <Icon name="mute" size={14} />}
                    {formatDuration(clip.out - clip.in)}
                  </span>
                  {handles(clip.id, 'clip')}
                </div>
              );
            })}
          </div>

          <div className="tl-track text" style={{ left: pad }}>
            {p.texts.map((x) => (
              <div
                key={x.id}
                className={`tl-item txt ${selectedId === x.id ? 'sel' : ''}`}
                style={{ left: x.start * pps, width: Math.max(8, (x.end - x.start) * pps) }}
                onClick={(e) => {
                  e.stopPropagation();
                  onSelect(x.id);
                }}
              >
                <span className="tl-label">{x.text || '…'}</span>
                {handles(x.id, 'text')}
              </div>
            ))}
          </div>

          <div className="tl-track audio" style={{ left: pad }}>
            {p.audio.map((a) => (
              <div
                key={a.id}
                className={`tl-item aud ${a.source} ${selectedId === a.id ? 'sel' : ''}`}
                style={{ left: a.start * pps, width: Math.max(8, (a.out - a.in) * pps) }}
                onClick={(e) => {
                  e.stopPropagation();
                  onSelect(a.id);
                }}
              >
                <span className="tl-label">
                  <Icon name="music" size={13} /> {assets.get(a.assetId)?.meta.name ?? ''}
                </span>
                {handles(a.id, 'audio')}
              </div>
            ))}
          </div>
        </div>
      </div>
      <div className="tl-playhead" />
      <div className="tl-legend" aria-hidden="true">
        <span>
          <Icon name="video" size={14} />
        </span>
        <span>
          <Icon name="text" size={14} />
        </span>
        <span>
          <Icon name="music" size={14} />
        </span>
      </div>
    </div>
  );
}
