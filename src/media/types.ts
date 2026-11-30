export type Kind = 'video' | 'audio' | 'image';

export type MediaInfo = {
  id: string;
  file: File;
  kind: Kind;
  name: string;
  /** นามสกุลเดิม (ตัวเล็ก ไม่มีจุด) */
  ext: string;
  size: number;
  duration?: number;
  width?: number;
  height?: number;
  fps?: number;
  videoCodec?: string | null;
  audioCodec?: string | null;
  videoBitrate?: number;
  audioBitrate?: number;
  sampleRate?: number;
  channels?: number;
  hasVideo: boolean;
  hasAudio: boolean;
  /** อ่านด้วยตัวแปลงเร็ว (ชิปของเครื่อง) ได้ไหม ถ้าไม่ได้จะใช้ตัวแปลงสำรอง */
  fastReadable: boolean;
  hasAlpha?: boolean;
  thumbUrl?: string;
  error?: string;
};

export const VIDEO_FORMATS = ['mp4', 'mov', 'webm', 'mkv', 'avi', 'ts'] as const;
export const AUDIO_FORMATS = ['mp3', 'm4a', 'wav', 'aac', 'ogg', 'opus', 'flac'] as const;
export const IMAGE_FORMATS = ['jpg', 'png', 'webp', 'gif', 'bmp'] as const;

export type VideoFormat = (typeof VIDEO_FORMATS)[number];
export type AudioFormat = (typeof AUDIO_FORMATS)[number];
export type ImageFormat = (typeof IMAGE_FORMATS)[number];

/** สิ่งที่จะทำกับไฟล์วิดีโอ: เป็นวิดีโอ, เป็น GIF หรือดึงเฉพาะเสียง */
export type VideoTarget = VideoFormat | 'gif' | AudioFormat;

export type VideoCodecChoice = 'auto' | 'avc' | 'hevc' | 'vp9' | 'av1';
export type QualityChoice = 'very-high' | 'high' | 'medium' | 'low' | 'very-low';

/** การตั้งค่าที่ผู้ใช้เห็น (โหมดมือโปรแก้ได้ทุกช่อง) */
export type Custom = {
  videoTarget: VideoTarget;
  videoCodec: VideoCodecChoice;
  /** ความละเอียดด้านสั้น เช่น 720 = 720p, 0 = เท่าเดิม */
  resolution: number;
  /** 'copy' = ไม่แปลงภาพใหม่ถ้าทำได้ (เร็วที่สุด คุณภาพเท่าเดิม) */
  videoQuality: QualityChoice | 'copy';
  /** Mbps ถ้ากำหนดจะใช้แทน videoQuality */
  videoBitrateMbps: number | null;
  /** บีบให้ไม่เกินกี่ MB (null = ไม่จำกัด) */
  targetSizeMB: number | null;
  fps: number;
  removeAudio: boolean;
  /** kbps, 0 = อัตโนมัติ */
  audioBitrate: number;
  trimStart: number | null;
  trimEnd: number | null;
  audioTarget: AudioFormat;
  mono: boolean;
  imageTarget: ImageFormat | 'keep';
  imageQuality: number;
  /** ด้านยาวสุดของรูป (px), 0 = เท่าเดิม */
  imageMaxSide: number;
  gifWidth: number;
  gifFps: number;
};

export type Preset = 'line' | 'social' | 'storage' | 'email' | 'convert';

export type Plan =
  | {
      kind: 'video';
      target: VideoFormat;
      copy: boolean;
      width?: number;
      height?: number;
      /** ใช้เมื่อไม่รู้ขนาดภาพต้นฉบับ: ย่อให้ด้านสั้นไม่เกินค่านี้ */
      maxShort?: number;
      codecs: string[];
      videoBitrate?: number;
      /** บีบตามขนาดที่กำหนด ห้ามเพิ่มอัตราข้อมูล */
      sizeLocked?: boolean;
      audioBitrate?: number;
      fps?: number;
      removeAudio: boolean;
      trim?: { start: number; end: number };
      estimate: number;
      warn?: string[];
    }
  | {
      kind: 'audio';
      target: AudioFormat;
      bitrate: number;
      mono: boolean;
      copy: boolean;
      trim?: { start: number; end: number };
      estimate: number;
      warn?: string[];
    }
  | {
      kind: 'gif';
      width: number;
      fps: number;
      trim?: { start: number; end: number };
      estimate: number;
      warn?: string[];
    }
  | {
      kind: 'image';
      target: ImageFormat;
      quality: number;
      width: number;
      height: number;
      estimate: number;
      warn?: string[];
    };

export type Progress = {
  /** 0..1 */
  value: number;
  /** ข้อความสถานะสั้นๆ */
  stage?: 'loading-engine' | 'working' | 'finishing';
};

export type Result = {
  blob: Blob;
  name: string;
  engine: 'fast' | 'compat' | 'image';
  /** ไฟล์ผลลัพธ์ใหญ่กว่าต้นฉบับ */
  biggerThanOriginal: boolean;
};
