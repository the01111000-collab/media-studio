/** บันทึก/แชร์ไฟล์: บน iPad จะเปิดหน้าแชร์ ให้เลือก "บันทึกวิดีโอ" "บันทึกไปยังไฟล์" หรือส่งเข้า LINE ได้ */
export async function shareFiles(files: File[]): Promise<'shared' | 'downloaded' | 'canceled'> {
  const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
  if (nav.share && nav.canShare?.({ files })) {
    try {
      await nav.share({ files });
      return 'shared';
    } catch (e) {
      if ((e as DOMException).name === 'AbortError') return 'canceled';
      // แชร์ไม่ได้ (เช่น ไฟล์ใหญ่เกิน) ดาวน์โหลดแทน
    }
  }
  for (const f of files) download(f);
  return 'downloaded';
}

export function download(file: File) {
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = file.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export function canShareFiles() {
  try {
    const f = new File(['x'], 'x.txt', { type: 'text/plain' });
    return !!(navigator as Navigator & { canShare?: (d: ShareData) => boolean }).canShare?.({ files: [f] });
  } catch {
    return false;
  }
}

export function formatBytes(n: number, lang: 'th' | 'en' = 'th') {
  if (!isFinite(n) || n < 0) return '–';
  const units = lang === 'th' ? ['ไบต์', 'KB', 'MB', 'GB'] : ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  while (n >= 1000 && i < units.length - 1) {
    n /= 1000;
    i++;
  }
  return `${n >= 100 || i === 0 ? Math.round(n) : n.toFixed(1)} ${units[i]}`;
}

export function formatDuration(sec: number) {
  if (!isFinite(sec) || sec < 0) return '–';
  sec = Math.round(sec);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}

/** กันหน้าจอดับระหว่างแปลงไฟล์ยาวๆ */
export async function keepAwake(): Promise<() => void> {
  try {
    const lock = await (navigator as Navigator & { wakeLock?: { request: (t: 'screen') => Promise<{ release: () => Promise<void> }> } }).wakeLock?.request('screen');
    return () => {
      lock?.release().catch(() => {});
    };
  } catch {
    return () => {};
  }
}
