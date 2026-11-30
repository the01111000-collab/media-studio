/** ส่งรูปจากเครื่องมือหนึ่งไปอีกเครื่องมือ (เช่น จากแยกรูปจากคลิป ไปแต่งรูป/ไดคัท) */
let pending: { file: File; tab?: string } | null = null;

export function handoffImage(file: File, tab?: string) {
  pending = { file, tab };
}

export function takeHandoffImage(): { file: File; tab?: string } | null {
  const p = pending;
  pending = null;
  return p;
}
