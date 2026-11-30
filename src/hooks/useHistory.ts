import { useCallback, useRef, useState } from 'react';

/** เก็บสถานะพร้อมประวัติ เพื่อให้กด "ย้อนกลับ" ได้ */
export function useHistory<T>(initial: T, limit = 80) {
  const [state, setRaw] = useState(initial);
  const cur = useRef(initial);
  const past = useRef<T[]>([]);
  const [depth, setDepth] = useState(0);

  const set = useCallback(
    (next: T | ((prev: T) => T), record = true) => {
      const value = typeof next === 'function' ? (next as (p: T) => T)(cur.current) : next;
      if (Object.is(value, cur.current)) return;
      if (record) {
        past.current.push(cur.current);
        if (past.current.length > limit) past.current.shift();
        setDepth(past.current.length);
      }
      cur.current = value;
      setRaw(value);
    },
    [limit],
  );

  /** จดสถานะปัจจุบันไว้ก่อนเริ่มลาก (การลากหลายครั้งย่อยจะนับเป็นขั้นเดียว) */
  const checkpoint = useCallback(() => {
    past.current.push(cur.current);
    if (past.current.length > limit) past.current.shift();
    setDepth(past.current.length);
  }, [limit]);

  /** แทนที่ทั้งหมดและล้างประวัติ (เช่น ตอนเปิดงานที่บันทึกไว้) */
  const reset = useCallback((value: T) => {
    past.current = [];
    cur.current = value;
    setRaw(value);
    setDepth(0);
  }, []);

  const undo = useCallback(() => {
    const prev = past.current.pop();
    if (prev === undefined) return;
    cur.current = prev;
    setRaw(prev);
    setDepth(past.current.length);
  }, []);

  return { state, set, undo, checkpoint, reset, canUndo: depth > 0, get: () => cur.current };
}
