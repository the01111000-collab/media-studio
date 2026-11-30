/** ส่งรูปจากเครื่องมือหนึ่งไปอีกเครื่องมือ (เช่น จากแยกรูปจากคลิป ไปแต่งรูป) */
let pending: File | null = null;

export function handoffImage(file: File) {
  pending = file;
}

export function takeHandoffImage(): File | null {
  const f = pending;
  pending = null;
  return f;
}
