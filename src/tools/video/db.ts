/** เก็บงานตัดต่อและไฟล์ไว้ในเครื่อง (IndexedDB) เพื่อปิดแอปแล้วกลับมาทำต่อได้ */
import type { Asset, Project } from './model';

const DB_NAME = 'media-studio';
const VERSION = 2;

type StoredAsset = { id: string; projectId: string; meta: Asset; blob: Blob };

let dbp: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  dbp ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('projects')) db.createObjectStore('projects', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('assets')) {
        const s = db.createObjectStore('assets', { keyPath: 'id' });
        s.createIndex('projectId', 'projectId');
      }
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  dbp.catch(() => (dbp = null));
  return dbp;
}

function wrap<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function store(name: 'projects' | 'assets' | 'kv', mode: IDBTransactionMode) {
  const db = await open();
  return db.transaction(name, mode).objectStore(name);
}

export async function listProjects(): Promise<Project[]> {
  try {
    const all = (await wrap((await store('projects', 'readonly')).getAll())) as Project[];
    return all.sort((a, b) => b.updated - a.updated);
  } catch {
    return [];
  }
}

export async function getProject(id: string): Promise<Project | undefined> {
  return (await wrap((await store('projects', 'readonly')).get(id))) as Project | undefined;
}

export async function saveProject(p: Project) {
  await wrap((await store('projects', 'readwrite')).put(p));
}

export async function deleteProject(id: string) {
  await wrap((await store('projects', 'readwrite')).delete(id));
  const s = await store('assets', 'readwrite');
  const keys = (await wrap(s.index('projectId').getAllKeys(id))) as string[];
  const s2 = await store('assets', 'readwrite');
  await Promise.all(keys.map((k) => wrap(s2.delete(k))));
}

export async function saveAsset(projectId: string, meta: Asset, blob: Blob) {
  const rec: StoredAsset = { id: meta.id, projectId, meta, blob };
  await wrap((await store('assets', 'readwrite')).put(rec));
}

export async function loadAssets(projectId: string): Promise<{ meta: Asset; file: File }[]> {
  const s = await store('assets', 'readonly');
  const recs = (await wrap(s.index('projectId').getAll(projectId))) as StoredAsset[];
  return recs.map((r) => ({ meta: r.meta, file: new File([r.blob], r.meta.name, { type: r.meta.type || r.blob.type }) }));
}

export async function deleteAsset(id: string) {
  await wrap((await store('assets', 'readwrite')).delete(id));
}

/** ขอให้เบราว์เซอร์ไม่ลบข้อมูลของแอปเอง */
export async function requestPersist() {
  try {
    if (navigator.storage?.persisted && !(await navigator.storage.persisted())) await navigator.storage.persist();
  } catch {
    /* ignore */
  }
}

export async function storageEstimate() {
  try {
    const e = await navigator.storage.estimate();
    return { used: e.usage ?? 0, quota: e.quota ?? 0 };
  } catch {
    return null;
  }
}

/** ที่เก็บข้อมูลทั่วไป (เช่น รูปที่แต่งค้างไว้) */
export async function kvGet<T>(key: string): Promise<T | undefined> {
  try {
    return (await wrap((await store('kv', 'readonly')).get(key))) as T | undefined;
  } catch {
    return undefined;
  }
}

export async function kvSet(key: string, value: unknown) {
  await wrap((await store('kv', 'readwrite')).put(value, key));
}

export async function kvDelete(key: string) {
  try {
    await wrap((await store('kv', 'readwrite')).delete(key));
  } catch {
    /* ignore */
  }
}
