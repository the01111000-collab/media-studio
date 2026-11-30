/**
 * ตัวเล่นตัวอย่าง: ใช้ตัวเล่นวิดีโอของเบราว์เซอร์ (ถอดรหัสด้วยชิปของเครื่อง) แล้ววาดลงผืนภาพ
 * พร้อมข้อความ เสียงทั้งหมดผ่าน Web Audio เพื่อให้ปรับระดับเสียงได้บน iPad
 */
import { clipAt, layout, totalDuration, type Project } from './model';
import type { LoadedAsset } from './assets';
import { drawMedia, drawTexts, type TextBox } from './render';

type MediaEl = HTMLVideoElement;

export class PreviewEngine {
  readonly canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private project: Project | null = null;
  private assets = new Map<string, LoadedAsset>();
  private mainEls = new Map<string, MediaEl>();
  private audioEls = new Map<string, MediaEl>();
  private host: HTMLDivElement;
  private ac: AudioContext | null = null;
  private gains = new WeakMap<HTMLMediaElement, GainNode>();
  private raf = 0;
  private dirty = true;
  private startPerf = 0;
  private startT = 0;
  private lastEmit = 0;
  t = 0;
  playing = false;
  highlightTextId?: string;
  textBoxes: TextBox[] = [];
  onTime?: (t: number, playing: boolean) => void;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d')!;
    this.host = document.createElement('div');
    this.host.setAttribute('aria-hidden', 'true');
    this.host.style.cssText = 'position:fixed;left:0;top:0;width:2px;height:2px;overflow:hidden;opacity:0;pointer-events:none;';
    document.body.appendChild(this.host);
    this.loop = this.loop.bind(this);
    this.raf = requestAnimationFrame(this.loop);
  }

  destroy() {
    cancelAnimationFrame(this.raf);
    for (const el of [...this.mainEls.values(), ...this.audioEls.values()]) {
      el.pause();
      el.removeAttribute('src');
      el.load();
    }
    this.host.remove();
    this.ac?.close().catch(() => {});
  }

  setSize(w: number, h: number) {
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
      this.dirty = true;
    }
  }

  setAssets(assets: Map<string, LoadedAsset>) {
    this.assets = assets;
    this.syncElements();
    this.dirty = true;
  }

  setProject(p: Project) {
    this.project = p;
    this.syncElements();
    const total = totalDuration(p);
    if (this.t > total) this.t = total;
    this.dirty = true;
  }

  redraw() {
    this.dirty = true;
  }

  private makeEl(url: string): MediaEl {
    const el = document.createElement('video');
    el.playsInline = true;
    el.preload = 'auto';
    el.crossOrigin = 'anonymous';
    el.src = url;
    el.addEventListener('seeked', () => (this.dirty = true));
    el.addEventListener('loadeddata', () => (this.dirty = true));
    this.host.appendChild(el);
    if (this.ac) this.connect(el);
    return el;
  }

  private syncElements() {
    const p = this.project;
    if (!p) return;
    const needMain = new Set(p.clips.map((c) => c.assetId).filter((id) => this.assets.get(id)?.meta.kind === 'video'));
    for (const id of needMain) {
      if (!this.mainEls.has(id)) {
        const a = this.assets.get(id);
        if (a) this.mainEls.set(id, this.makeEl(a.url));
      }
    }
    for (const [id, el] of this.mainEls) {
      if (!needMain.has(id)) {
        el.pause();
        el.remove();
        this.mainEls.delete(id);
      }
    }
    const needAudio = new Set(p.audio.map((a) => a.id));
    for (const a of p.audio) {
      if (!this.audioEls.has(a.id)) {
        const asset = this.assets.get(a.assetId);
        if (asset) this.audioEls.set(a.id, this.makeEl(asset.url));
      }
    }
    for (const [id, el] of this.audioEls) {
      if (!needAudio.has(id)) {
        el.pause();
        el.remove();
        this.audioEls.delete(id);
      }
    }
  }

  private connect(el: HTMLMediaElement) {
    if (!this.ac || this.gains.has(el)) return;
    try {
      const src = this.ac.createMediaElementSource(el);
      const g = this.ac.createGain();
      src.connect(g).connect(this.ac.destination);
      this.gains.set(el, g);
    } catch {
      /* ใช้ปิด/เปิดเสียงแบบธรรมดาแทน */
    }
  }

  private setVolume(el: HTMLMediaElement, v: number) {
    const g = this.gains.get(el);
    if (g) {
      el.muted = false;
      g.gain.value = v;
    } else {
      el.muted = v <= 0.001;
      try {
        el.volume = Math.min(1, v);
      } catch {
        /* iPad ไม่ให้ตั้งระดับเสียงตรงๆ */
      }
    }
  }

  /** ต้องเรียกจากการแตะของผู้ใช้ (iPad อนุญาตให้เล่นเสียงเฉพาะตอนนั้น) */
  play() {
    const p = this.project;
    if (!p) return;
    const total = totalDuration(p);
    if (total <= 0) return;
    if (this.t >= total - 0.05) this.t = 0;
    try {
      if (!this.ac) {
        const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        this.ac = new AC();
        for (const el of [...this.mainEls.values(), ...this.audioEls.values()]) this.connect(el);
      }
      this.ac.resume().catch(() => {});
    } catch {
      /* ignore */
    }
    // ปลดล็อกทุกตัวเล่นในจังหวะที่ผู้ใช้แตะ
    for (const el of [...this.mainEls.values(), ...this.audioEls.values()]) {
      if (el.paused) {
        this.setVolume(el, 0);
        el.play()
          .then(() => {
            if (!this.playing) el.pause();
          })
          .catch(() => {});
      }
    }
    this.playing = true;
    this.startPerf = performance.now();
    this.startT = this.t;
    this.dirty = true;
  }

  pause() {
    this.playing = false;
    for (const el of [...this.mainEls.values(), ...this.audioEls.values()]) el.pause();
    this.dirty = true;
    this.onTime?.(this.t, false);
  }

  seek(t: number) {
    const total = this.project ? totalDuration(this.project) : 0;
    this.t = Math.max(0, Math.min(t, total));
    if (this.playing) {
      this.startPerf = performance.now();
      this.startT = this.t;
    }
    this.dirty = true;
  }

  private syncPlayback() {
    const p = this.project!;
    const t = this.t;
    const cur = clipAt(p, t);
    const items = layout(p);
    const idx = cur ? items.findIndex((i) => i.clip.id === cur.clip.id) : -1;
    const next = idx >= 0 ? items[idx + 1] : undefined;
    const activeEl = cur && this.mainEls.get(cur.clip.assetId);
    const nextEl = next && next.clip.assetId !== cur?.clip.assetId ? this.mainEls.get(next.clip.assetId) : undefined;

    for (const [, el] of this.mainEls) {
      if (el !== activeEl && el !== nextEl && !el.paused) el.pause();
    }
    if (cur && activeEl) {
      const src = cur.clip.in + (t - cur.start);
      this.setVolume(activeEl, cur.clip.muted ? 0 : cur.clip.volume);
      if (activeEl.paused) {
        if (Math.abs(activeEl.currentTime - src) > 0.05) activeEl.currentTime = src;
        activeEl.play().catch(() => {});
      } else if (Math.abs(activeEl.currentTime - src) > 0.3) {
        activeEl.currentTime = src;
      }
    }
    // เตรียมคลิปถัดไปไว้ล่วงหน้า ให้ต่อกันลื่น
    if (next && nextEl && cur && t > cur.end - 0.8) {
      if (!nextEl.paused) nextEl.pause();
      if (Math.abs(nextEl.currentTime - next.clip.in) > 0.05 && !nextEl.seeking) nextEl.currentTime = next.clip.in;
    }

    for (const a of p.audio) {
      const el = this.audioEls.get(a.id);
      if (!el) continue;
      const len = a.out - a.in;
      if (t >= a.start && t < a.start + len) {
        const src = a.in + (t - a.start);
        this.setVolume(el, a.volume);
        if (el.paused) {
          el.currentTime = src;
          el.play().catch(() => {});
        } else if (Math.abs(el.currentTime - src) > 0.3) el.currentTime = src;
      } else if (!el.paused) el.pause();
    }
  }

  private syncPaused() {
    const p = this.project!;
    const cur = clipAt(p, this.t);
    if (!cur) return;
    const el = this.mainEls.get(cur.clip.assetId);
    if (!el) return;
    const src = Math.min(cur.clip.in + (this.t - cur.start), Math.max(cur.clip.in, cur.clip.out - 0.02));
    if (Math.abs(el.currentTime - src) > 0.02 && !el.seeking) el.currentTime = src;
  }

  private loop(now: number) {
    this.raf = requestAnimationFrame(this.loop);
    const p = this.project;
    if (!p) return;
    if (this.playing) {
      const total = totalDuration(p);
      this.t = this.startT + (now - this.startPerf) / 1000;
      if (this.t >= total) {
        this.t = total;
        this.pause();
      } else {
        this.syncPlayback();
      }
      this.dirty = true;
      if (now - this.lastEmit > 60) {
        this.lastEmit = now;
        this.onTime?.(this.t, this.playing);
      }
    } else if (this.dirty) {
      this.syncPaused();
    }
    if (this.dirty) {
      this.dirty = false;
      this.draw();
    }
  }

  private draw() {
    const p = this.project!;
    const W = this.canvas.width;
    const H = this.canvas.height;
    const ctx = this.ctx;
    const cur = clipAt(p, Math.min(this.t, Math.max(0, totalDuration(p) - 0.001)));
    if (!cur) {
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, W, H);
    } else {
      const asset = this.assets.get(cur.clip.assetId);
      if (asset?.meta.kind === 'image' && asset.image) {
        drawMedia(ctx, W, H, asset.image, asset.image.width, asset.image.height, cur.clip.fit);
      } else {
        const el = this.mainEls.get(cur.clip.assetId);
        if (el && el.readyState >= 2) drawMedia(ctx, W, H, el, el.videoWidth, el.videoHeight, cur.clip.fit);
        else if (!el) drawMedia(ctx, W, H, null, 0, 0, 'contain');
        else {
          // ภาพยังไม่พร้อม รอวาดรอบถัดไป
          this.dirty = true;
          return;
        }
      }
    }
    this.textBoxes = drawTexts(ctx, W, H, p.texts, this.t, this.playing ? undefined : this.highlightTextId);
  }
}
