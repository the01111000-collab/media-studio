/**
 * ตัวรัน AI ในเครื่อง (onnxruntime-web)
 * - ไฟล์ตัวรันมากับแอป (ทำงานได้แม้ไม่มีเน็ตหลังโหลดครั้งแรก)
 * - ตัว AI โหลดจาก Hugging Face ครั้งแรกครั้งเดียว แล้วเก็บไว้ในเครื่อง
 */
import type * as OrtNS from 'onnxruntime-web';
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';

export type Ort = typeof OrtNS;

const HF = 'https://huggingface.co';
export const MODELS = {
  migan: { url: `${HF}/andraniksargsyan/migan/resolve/main/migan_pipeline_v2.onnx`, mb: 28 },
  modnet: { url: `${HF}/Xenova/modnet/resolve/main/onnx/model_quantized.onnx`, mb: 7 },
  samEncoder: { url: `${HF}/Xenova/slimsam-77-uniform/resolve/main/onnx/vision_encoder_quantized.onnx`, mb: 9 },
  samDecoder: { url: `${HF}/Xenova/slimsam-77-uniform/resolve/main/onnx/prompt_encoder_mask_decoder_quantized.onnx`, mb: 5 },
} as const;
export type ModelName = keyof typeof MODELS;

const CACHE = 'ms-ai-models-v1';

let ortP: Promise<Ort> | null = null;
export function loadOrt(): Promise<Ort> {
  ortP ??= import('onnxruntime-web/wasm').then((ort) => {
    ort.env.wasm.wasmPaths = { wasm: wasmUrl };
    // GitHub Pages ไม่รองรับหลายเธรด ใช้เธรดเดียว
    ort.env.wasm.numThreads = 1;
    return ort as unknown as Ort;
  });
  ortP.catch(() => (ortP = null));
  return ortP;
}

export type LoadProgress = (loadedMB: number, totalMB: number) => void;

/** โหลดไฟล์ตัว AI (ใช้ของที่เก็บไว้ถ้ามี) */
export async function fetchModel(name: ModelName, onProgress?: LoadProgress): Promise<Uint8Array> {
  const { url, mb } = MODELS[name];
  let cache: Cache | null = null;
  try {
    cache = await caches.open(CACHE);
    const hit = await cache.match(url);
    if (hit) return new Uint8Array(await hit.arrayBuffer());
  } catch {
    cache = null;
  }
  const res = await fetch(url, { mode: 'cors' });
  if (!res.ok || !res.body) throw new Error(`model ${name}: HTTP ${res.status}`);
  const total = Number(res.headers.get('content-length')) || mb * 1e6;
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
    onProgress?.(got / 1e6, total / 1e6);
  }
  const buf = new Uint8Array(got);
  let o = 0;
  for (const c of chunks) {
    buf.set(c, o);
    o += c.length;
  }
  try {
    await cache?.put(url, new Response(buf, { headers: { 'content-type': 'application/octet-stream' } }));
  } catch {
    /* พื้นที่ไม่พอ: ใช้ได้แต่ครั้งหน้าต้องโหลดใหม่ */
  }
  return buf;
}

const sessions = new Map<ModelName, Promise<OrtNS.InferenceSession>>();

export function getSession(name: ModelName, onProgress?: LoadProgress): Promise<OrtNS.InferenceSession> {
  let p = sessions.get(name);
  if (!p) {
    p = (async () => {
      const ort = await loadOrt();
      const bytes = await fetchModel(name, onProgress);
      return ort.InferenceSession.create(bytes, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
    })();
    p.catch(() => sessions.delete(name));
    sessions.set(name, p);
  }
  return p;
}

export async function isModelCached(name: ModelName) {
  try {
    const cache = await caches.open(CACHE);
    return !!(await cache.match(MODELS[name].url));
  } catch {
    return false;
  }
}

/** ให้หน้าจอได้อัปเดตก่อนเริ่มงานหนัก */
export const nextFrame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
