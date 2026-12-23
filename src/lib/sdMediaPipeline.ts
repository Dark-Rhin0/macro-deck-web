// src/lib/sdMediaPipeline.ts

export const SCREEN_W = 320;
export const SCREEN_H = 240;
export const RAW_FRAME_BYTES = SCREEN_W * SCREEN_H * 2; // 153600 B
export const ANIM_HEADER_BYTES = 14; // __attribute__((packed)) RawAnimHeader
export const ANIM_MAX_SECONDS = 8;
export const ANIM_MAX_BYTES = 12 * 1024 * 1024;
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
export const MAX_JPEG_FILE_BYTES = 1024 * 1024; // MEDIA_IMG max 1 MB
export const SD_CHUNK_SIZE = 2048; // <= SD_RX_CHUNK_MAX (4096) của firmware
export const MJPEG_QUALITY = 0.60;

// Firmware hiện cấp MJPEG_BUF_INTERNAL_CYD = 30720 B, fallback SRAM thấp nhất = 28672 B.
// Sau khi sửa macro firmware lên 61440 B (hoặc dùng PSRAM), có thể nâng hằng số này.
export const MJPEG_MAX_FRAME_BYTES = 28 * 1024;

export type TargetSdFormat = "rgb565" | "jpg" | "anim565" | "mjpeg" | "raw_stream";
export type FitMode = "contain" | "cover" | "fill" | "none";

export interface MediaDecision {
  format: TargetSdFormat;
  sdPath: string;
  fps: number; // 0 = free-run cho .mjpeg
  reason: string;
  frameCount?: number;
  maxFrameBytes?: number;
  playOk?: boolean;
  playMessage?: string;
}

export interface PreparedSdMedia {
  blob: Blob;
  decision: MediaDecision;
}

export interface DecodedGifFrame {
  canvas: HTMLCanvasElement;
  delayMs: number;
}

export interface MjpegFrameInfo {
  offset: number;
  length: number;
  width: number;
  height: number;
  bytes: Uint8Array;
}

export interface MjpegInspection {
  frames: MjpegFrameInfo[];
  maxFrameBytes: number;
  width: number;
  height: number;
  hasOversizedFrame: boolean;
  hasNonNativeDimensions: boolean;
}

export interface Anim565Info {
  width: number;
  height: number;
  fps: number;
  frames: number;
  expectedBytes: number;
  frameBytes: number;
}

export interface SerialChannel {
  write: (data: Uint8Array | string) => Promise<void>;
  readLine: (
    timeoutMs?: number,
    predicate?: (line: string) => boolean
  ) => Promise<string>;
  runExclusive?: <T>(fn: () => Promise<T>) => Promise<T>;
}

export interface PrepareMediaOptions {
  slug?: string;
  fit?: FitMode;
  targetFps?: number; // 0 = free-run cho .mjpeg
  maxVideoSec?: number;
  jpegQuality?: number;
  maxMjpegFrameBytes?: number;
  forceAnim565?: boolean;
  preferJpgForImage?: boolean;
  onStage?: (msg: string) => void;
  onProgress?: (sent: number, total: number) => void;
}

export interface IngestMediaOptions extends PrepareMediaOptions {
  playAfterUpload?: boolean;
}

export class FileTooLargeError extends Error {
  public readonly sizeBytes: number;
  public readonly maxBytes: number;

  constructor(sizeBytes: number, maxBytes = MAX_UPLOAD_BYTES) {
    const actualMb = (sizeBytes / (1024 * 1024)).toFixed(2);
    const maxMb = (maxBytes / (1024 * 1024)).toFixed(0);
    super(`File quá lớn (${actualMb} MB). Tối đa cho phép: ${maxMb} MB.`);
    this.name = "FileTooLargeError";
    this.sizeBytes = sizeBytes;
    this.maxBytes = maxBytes;
  }
}

export function assertUploadSizeWithin5Mb(file: File): void {
  if (file.size > MAX_UPLOAD_BYTES) {
    throw new FileTooLargeError(file.size, MAX_UPLOAD_BYTES);
  }
}

// Giữ alias tương thích ngược nếu nơi khác vẫn import tên cũ
export const assertUploadSizeWithin8Mb = assertUploadSizeWithin5Mb;

function toSafeSlug(slug?: string): string {
  const cleaned = (slug || "boot")
    .replace(/^(?:\/(?:media|mjpeg))?\//i, "")
    .replace(/\.[^.]+$/, "")
    .replace(/[^a-zA-Z0-9_-]/g, "_")
    .replace(/_{2,}/g, "_")
    .replace(/^[._-]+/, "");
  return cleaned || "boot";
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function clampFps(value: number | undefined, fallback: number, allowZero: boolean): number {
  const raw = value === undefined || !Number.isFinite(value) ? fallback : Math.round(value);
  if (allowZero && raw <= 0) return 0;
  return Math.max(1, Math.min(60, raw));
}

function isNativeOrientation(width: number, height: number): boolean {
  return (
    (width === SCREEN_W && height === SCREEN_H) ||
    (width === SCREEN_H && height === SCREEN_W)
  );
}

export function normalizeSdMediaPath(sdPath: string): string {
  const raw = sdPath.replace(/[\r\n|]/g, "").trim().replace(/\\/g, "/");
  if (!raw) throw new Error("Đường dẫn thẻ SD trống.");

  const withSlash = raw.startsWith("/") ? raw : `/${raw}`;
  const parts = withSlash.split("/").filter(Boolean);
  if (parts.length === 0) {
    throw new Error("Đường dẫn thẻ SD thiếu tên file.");
  }
  if (parts.some((p) => p === "." || p === ".." || p.startsWith("._"))) {
    throw new Error("Đường dẫn SD không được chứa '..', '.' hoặc file hệ thống '._*'.");
  }
  // Firmware ensureParentDirsOnSd chỉ tạo thư mục cha 1 cấp
  if (parts.length > 2) {
    const file = parts[parts.length - 1];
    return `/media/${file}`;
  }
  return `/${parts.join("/")}`;
}

export function isValidJpegBytes(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[bytes.length - 2] === 0xff &&
    bytes[bytes.length - 1] === 0xd9
  );
}

function getJpegDimensionsFromFrame(frame: Uint8Array): { width: number; height: number } {
  let pos = 2;
  while (pos + 3 < frame.length) {
    if (frame[pos] !== 0xff) {
      pos++;
      continue;
    }
    while (pos < frame.length && frame[pos] === 0xff) pos++;
    if (pos >= frame.length) break;

    const marker = frame[pos++];
    if (marker === 0xd9 || marker === 0xda) break; // EOI hoặc SOS
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (pos + 1 >= frame.length) break;

    const segLen = (frame[pos] << 8) | frame[pos + 1];
    if (segLen < 2 || pos + segLen > frame.length) break;

    // SOF0 / SOF1 / SOF2
    if ((marker === 0xc0 || marker === 0xc1 || marker === 0xc2) && segLen >= 7) {
      const height = (frame[pos + 3] << 8) | frame[pos + 4];
      const width = (frame[pos + 5] << 8) | frame[pos + 6];
      return { width, height };
    }
    pos += segLen;
  }
  return { width: 0, height: 0 };
}

/**
 * Tách các frame JPEG FF D8 ... FF D9 trong stream raw MJPEG.
 * Đi qua từng segment marker và chỉ kết thúc ở EOI thật sau SOS.
 */
export function extractMjpegFrames(bytes: Uint8Array): MjpegFrameInfo[] {
  const frames: MjpegFrameInfo[] = [];
  let pos = 0;

  while (pos + 3 < bytes.length) {
    if (bytes[pos] !== 0xff || bytes[pos + 1] !== 0xd8) {
      pos++;
      continue;
    }

    const start = pos;
    let p = pos + 2;
    let foundEnd = -1;

    while (p + 1 < bytes.length) {
      if (bytes[p] !== 0xff) {
        p++;
        continue;
      }
      while (p < bytes.length && bytes[p] === 0xff) p++;
      if (p >= bytes.length) break;

      const marker = bytes[p++];
      if (marker === 0xd9) {
        foundEnd = p;
        break;
      }
      if (marker === 0xd8) {
        // SOI mới xuất hiện bất thường -> reset tìm từ đây
        p -= 2;
        break;
      }
      if (marker === 0x01 || marker === 0x00 || (marker >= 0xd0 && marker <= 0xd7)) {
        continue;
      }

      if (p + 1 >= bytes.length) break;
      const segLen = (bytes[p] << 8) | bytes[p + 1];
      if (segLen < 2 || p + segLen > bytes.length) break;
      p += segLen;

      if (marker === 0xda) {
        // Start Of Scan: quét entropy data, bỏ qua byte stuffing FF 00 và RSTn
        while (p + 1 < bytes.length) {
          if (bytes[p] !== 0xff) {
            p++;
            continue;
          }
          const next = bytes[p + 1];
          if (next === 0x00 || (next >= 0xd0 && next <= 0xd7)) {
            p += 2;
            continue;
          }
          if (next === 0xff) {
            p++;
            continue;
          }
          if (next === 0xd9) {
            foundEnd = p + 2;
            break;
          }
          // Marker khác kết thúc scan (trường hợp DNL hoặc frame lỗi)
          p += 2;
          break;
        }
        if (foundEnd !== -1) break;
      }
    }

    if (foundEnd !== -1 && foundEnd - start >= 128) {
      const frameBytes = bytes.slice(start, foundEnd);
      const dims = getJpegDimensionsFromFrame(frameBytes);
      frames.push({
        offset: start,
        length: frameBytes.byteLength,
        width: dims.width,
        height: dims.height,
        bytes: frameBytes,
      });
      pos = foundEnd;
    } else {
      pos = start + 2;
    }
  }

  return frames;
}

export function inspectMjpegBytes(
  bytes: Uint8Array,
  maxFrameBytes = MJPEG_MAX_FRAME_BYTES
): MjpegInspection {
  const frames = extractMjpegFrames(bytes);
  let largest = 0;
  let hasOversizedFrame = false;
  let hasNonNativeDimensions = false;

  for (const frame of frames) {
    if (frame.length > largest) largest = frame.length;
    if (frame.length > maxFrameBytes) hasOversizedFrame = true;
    if (!isNativeOrientation(frame.width, frame.height)) {
      hasNonNativeDimensions = true;
    }
  }

  return {
    frames,
    maxFrameBytes: largest,
    width: frames[0]?.width ?? 0,
    height: frames[0]?.height ?? 0,
    hasOversizedFrame,
    hasNonNativeDimensions,
  };
}

export function inspectAnim565Bytes(bytes: Uint8Array): Anim565Info {
  if (bytes.byteLength < ANIM_HEADER_BYTES) {
    throw new Error("File .anim565 quá ngắn (thiếu header 14 byte).");
  }

  const isMagicOk =
    bytes[0] === 0x52 && // R
    bytes[1] === 0x47 && // G
    bytes[2] === 0x42 && // B
    bytes[3] === 0x35;   // 5
  if (!isMagicOk) {
    throw new Error("Header .anim565 không hợp lệ (magic phải là 'RGB5').");
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint16(4, true);
  const height = view.getUint16(6, true);
  const fps = view.getUint8(8);
  const frames = view.getUint32(10, true);

  if (!isNativeOrientation(width, height)) {
    throw new Error(
      `Kích thước .anim565 không được hỗ trợ (${width}x${height}). Firmware chỉ nhận 320x240 hoặc 240x320.`
    );
  }
  if (frames === 0) {
    throw new Error("File .anim565 có số frame = 0.");
  }

  const frameBytes = width * height * 2;
  const expectedBytes = ANIM_HEADER_BYTES + frames * frameBytes;
  if (bytes.byteLength !== expectedBytes) {
    throw new Error(
      `Kích thước .anim565 không khớp: thực tế ${bytes.byteLength} B, cần ${expectedBytes} B (header 14 B + ${frames} × ${frameBytes} B).`
    );
  }

  return {
    width,
    height,
    fps: fps >= 1 && fps <= 60 ? fps : 25,
    frames,
    expectedBytes,
    frameBytes,
  };
}

export function decodeRgb565ToCanvas(
  rgb565: Uint8Array,
  width = SCREEN_W,
  height = SCREEN_H
): HTMLCanvasElement {
  const expected = width * height * 2;
  if (rgb565.byteLength !== expected) {
    throw new Error(`Dữ liệu RGB565 sai kích thước (${rgb565.byteLength}/${expected} B).`);
  }

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Không tạo được Canvas 2D.");

  const imgData = ctx.createImageData(width, height);
  const out = imgData.data;
  let src = 0;

  for (let i = 0; i < out.length; i += 4) {
    const val = rgb565[src] | (rgb565[src + 1] << 8);
    src += 2;
    const r5 = (val >> 11) & 0x1f;
    const g6 = (val >> 5) & 0x3f;
    const b5 = val & 0x1f;
    out[i] = (r5 << 3) | (r5 >> 2);
    out[i + 1] = (g6 << 2) | (g6 >> 4);
    out[i + 2] = (b5 << 3) | (b5 >> 2);
    out[i + 3] = 255;
  }

  ctx.putImageData(imgData, 0, 0);
  return canvas;
}

export async function decodeJpegBytesToCanvas(
  jpegBytes: Uint8Array,
  fit: FitMode = "contain",
  targetW = SCREEN_W,
  targetH = SCREEN_H
): Promise<HTMLCanvasElement> {
  const blob = new Blob([toArrayBuffer(jpegBytes)], { type: "image/jpeg" });
  const canvas = document.createElement("canvas");
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("Không tạo được Canvas 2D.");

  if (typeof createImageBitmap === "function") {
    const bitmap = await createImageBitmap(blob);
    try {
      drawFittedToCanvas(ctx, bitmap, bitmap.width, bitmap.height, fit, targetW, targetH);
      return canvas;
    } finally {
      bitmap.close();
    }
  }

  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    drawFittedToCanvas(
      ctx,
      img,
      img.naturalWidth || targetW,
      img.naturalHeight || targetH,
      fit,
      targetW,
      targetH
    );
    return canvas;
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function writeAndWaitLine(
  serial: SerialChannel,
  data: Uint8Array | string,
  timeoutMs: number,
  predicate: (line: string) => boolean
): Promise<string> {
  const responsePromise = serial.readLine(timeoutMs, predicate);
  try {
    await serial.write(data);
  } catch (error) {
    void responsePromise.catch(() => undefined);
    throw error;
  }
  return responsePromise;
}

export function rgbaToRgb565(rgba: Uint8ClampedArray): Uint8Array {
  const out = new Uint8Array(RAW_FRAME_BYTES);
  let dst = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    const r = rgba[i] >> 3;
    const g = rgba[i + 1] >> 2;
    const b = rgba[i + 2] >> 3;
    const rgb = (r << 11) | (g << 5) | b;
    out[dst++] = rgb & 0xff;
    out[dst++] = (rgb >> 8) & 0xff;
  }
  return out;
}

export function drawFittedToCanvas(
  ctx: CanvasRenderingContext2D,
  source: CanvasImageSource,
  srcW: number,
  srcH: number,
  fit: FitMode = "contain",
  width = SCREEN_W,
  height = SCREEN_H
): void {
  ctx.fillStyle = "#000000";
  ctx.fillRect(0, 0, width, height);

  if (!srcW || !srcH) return;

  if (fit === "fill") {
    ctx.drawImage(source, 0, 0, width, height);
    return;
  }
  if (fit === "none") {
    const dx = Math.round((width - srcW) / 2);
    const dy = Math.round((height - srcH) / 2);
    ctx.drawImage(source, dx, dy);
    return;
  }

  const scale =
    fit === "cover"
      ? Math.max(width / srcW, height / srcH)
      : Math.min(width / srcW, height / srcH);
  const dw = srcW * scale;
  const dh = srcH * scale;
  const dx = Math.round((width - dw) / 2);
  const dy = Math.round((height - dh) / 2);
  ctx.drawImage(source, dx, dy, dw, dh);
}

async function canvasToJpegOnce(
  canvas: HTMLCanvasElement,
  quality: number
): Promise<Uint8Array> {
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (result) => {
        if (result) resolve(result);
        else reject(new Error("Encode JPEG thất bại."));
      },
      "image/jpeg",
      quality
    );
  });
  return new Uint8Array(await blob.arrayBuffer());
}

/**
 * Tự hạ dần JPEG quality để frame luôn <= maxBytes (mặc định 28 KB cho SRAM CYD).
 */
export async function encodeJpegWithinLimit(
  canvas: HTMLCanvasElement,
  preferredQuality = MJPEG_QUALITY,
  maxBytes = MJPEG_MAX_FRAME_BYTES
): Promise<Uint8Array> {
  const startQ = Math.max(0.12, Math.min(0.92, preferredQuality));
  const candidates: number[] = [];
  for (let q = startQ; q >= 0.14; q -= 0.08) {
    candidates.push(Number(q.toFixed(2)));
  }
  if (candidates[candidates.length - 1] > 0.10) {
    candidates.push(0.10);
  }

  let smallest: Uint8Array | null = null;
  for (const q of candidates) {
    const bytes = await canvasToJpegOnce(canvas, q);
    if (bytes.byteLength <= maxBytes) {
      return bytes;
    }
    if (!smallest || bytes.byteLength < smallest.byteLength) {
      smallest = bytes;
    }
  }

  throw new Error(
    `Không thể nén frame JPEG xuống dưới ${Math.round(maxBytes / 1024)} KB (nhỏ nhất: ${Math.ceil(
      (smallest?.byteLength ?? 0) / 1024
    )} KB).`
  );
}

export async function decodeGifFrames(
  blob: Blob,
  fit: FitMode = "contain",
  maxFrames = 90,
  fallbackFps = 10
): Promise<DecodedGifFrame[]> {
  const Win = window as unknown as {
    ImageDecoder?: new (init: { type: string; data: BufferSource }) => {
      tracks: { ready: Promise<void>; selectedTrack: { frameCount: number } };
      decode: (opts: { frameIndex: number }) => Promise<{
        image: {
          displayWidth: number;
          displayHeight: number;
          duration?: number;
          close: () => void;
        };
      }>;
      close: () => void;
    };
  };

  const buffer = await blob.arrayBuffer();

  if (Win.ImageDecoder) {
    const decoder = new Win.ImageDecoder({
      type: blob.type || "image/gif",
      data: buffer,
    });
    try {
      await decoder.tracks.ready;
      const total = Math.min(
        Math.max(1, decoder.tracks.selectedTrack.frameCount || 1),
        maxFrames
      );
      const frames: DecodedGifFrame[] = [];
      for (let i = 0; i < total; i++) {
        const { image } = await decoder.decode({ frameIndex: i });
        const canvas = document.createElement("canvas");
        canvas.width = SCREEN_W;
        canvas.height = SCREEN_H;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (ctx) {
          drawFittedToCanvas(
            ctx,
            image as unknown as CanvasImageSource,
            image.displayWidth || SCREEN_W,
            image.displayHeight || SCREEN_H,
            fit
          );
        }
        const durUs = image.duration ?? (1000 / Math.max(1, fallbackFps)) * 1000;
        const delayMs = Math.max(40, Math.min(1000, Math.round(durUs / 1000)));
        frames.push({ canvas, delayMs });
        image.close();
      }
      if (frames.length > 0) return frames;
    } finally {
      decoder.close();
    }
  }

  // Fallback parser thủ công khi trình duyệt không hỗ trợ ImageDecoder
  const bytes = new Uint8Array(buffer);
  const subBlobs: Array<{ blob: Blob; delayMs: number }> = [];
  if (bytes.length > 13 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
    const gctFlag = (bytes[10] & 0x80) !== 0;
    const gctSize = gctFlag ? 3 * (1 << ((bytes[10] & 0x07) + 1)) : 0;
    const headerEnd = Math.min(bytes.length, 13 + gctSize);
    const headerSlice = bytes.slice(0, headerEnd);
    let pos = headerEnd;
    let pendingDelayMs = Math.round(1000 / Math.max(1, fallbackFps));
    let pendingGce: Uint8Array | null = null;

    while (pos < bytes.length && subBlobs.length < maxFrames) {
      const intro = bytes[pos];
      if (intro === 0x3b) break;
      if (intro === 0x21 && pos + 1 < bytes.length && bytes[pos + 1] === 0xf9) {
        const blockStart = pos;
        pos += 2;
        const size = bytes[pos] ?? 0;
        if (size === 4 && pos + 5 < bytes.length) {
          const delayCs = bytes[pos + 2] | (bytes[pos + 3] << 8);
          pendingDelayMs = Math.max(40, Math.min(1000, delayCs * 10));
        }
        pos += 1 + size;
        while (pos < bytes.length && bytes[pos] !== 0) pos += 1 + bytes[pos];
        if (pos < bytes.length) pos++;
        pendingGce = bytes.slice(blockStart, pos);
        continue;
      }
      if (intro === 0x2c && pos + 9 < bytes.length) {
        const start = pos;
        const lctFlag = (bytes[pos + 9] & 0x80) !== 0;
        const lctSize = lctFlag ? 3 * (1 << ((bytes[pos + 9] & 0x07) + 1)) : 0;
        pos += 10 + lctSize;
        if (pos < bytes.length) pos++;
        while (pos < bytes.length && bytes[pos] !== 0) pos += 1 + bytes[pos];
        if (pos < bytes.length) pos++;
        const frameBytes = bytes.slice(start, pos);
        const parts: BlobPart[] = [
          toArrayBuffer(headerSlice),
          ...(pendingGce ? [toArrayBuffer(pendingGce)] : []),
          toArrayBuffer(frameBytes),
          toArrayBuffer(new Uint8Array([0x3b])),
        ];
        subBlobs.push({
          blob: new Blob(parts, { type: "image/gif" }),
          delayMs: pendingDelayMs,
        });
        pendingGce = null;
        continue;
      }
      pos++;
    }
  }

  const decoded: DecodedGifFrame[] = [];
  for (const entry of subBlobs) {
    const url = URL.createObjectURL(entry.blob);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      const canvas = document.createElement("canvas");
      canvas.width = SCREEN_W;
      canvas.height = SCREEN_H;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (ctx) {
        drawFittedToCanvas(ctx, img, img.naturalWidth || SCREEN_W, img.naturalHeight || SCREEN_H, fit);
      }
      decoded.push({ canvas, delayMs: entry.delayMs });
    } catch {
      // Bỏ qua frame lỗi
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  if (decoded.length > 0) return decoded;

  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = SCREEN_W;
    canvas.height = SCREEN_H;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (ctx) {
      drawFittedToCanvas(ctx, img, img.naturalWidth || SCREEN_W, img.naturalHeight || SCREEN_H, fit);
    }
    return [{ canvas, delayMs: Math.max(80, Math.round(1000 / Math.max(1, fallbackFps))) }];
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function decideSdMediaFormat(opts: {
  kind: "image" | "animation";
  durationSec: number;
  targetFps?: number;
  slug?: string;
  forceAnim565?: boolean;
  preferJpgForImage?: boolean;
}): MediaDecision {
  const safeSlug = toSafeSlug(opts.slug);

  if (opts.kind === "image") {
    if (opts.preferJpgForImage) {
      return {
        format: "jpg",
        sdPath: `/media/${safeSlug}.jpg`,
        fps: 0,
        reason: "Ảnh tĩnh -> .jpg chuẩn (MEDIA_IMG, tối đa 1 MB)",
      };
    }
    return {
      format: "rgb565",
      sdPath: `/media/${safeSlug}.565`,
      fps: 0,
      reason: "Ảnh tĩnh -> .565 raw RGB565 (153,600 B, 320×240 ngang)",
    };
  }

  const mjpegFps = clampFps(opts.targetFps, 12, true);
  const animFps = clampFps(opts.targetFps, 12, false);
  const frameCount = Math.max(1, Math.ceil(opts.durationSec * animFps));
  const estimatedRawBytes = ANIM_HEADER_BYTES + frameCount * RAW_FRAME_BYTES;

  if (
    opts.forceAnim565 === true &&
    opts.durationSec <= ANIM_MAX_SECONDS &&
    estimatedRawBytes <= ANIM_MAX_BYTES
  ) {
    return {
      format: "anim565",
      sdPath: `/media/${safeSlug}.anim565`,
      fps: animFps,
      reason: `Xuất .anim565 (${opts.durationSec.toFixed(1)}s, header 14 B)`,
    };
  }

  return {
    format: "mjpeg",
    sdPath: `/mjpeg/${safeSlug}.mjpeg`,
    fps: mjpegFps,
    reason:
      mjpegFps === 0
        ? "Clip động -> .mjpeg (free-run max tốc độ CYD)"
        : `Clip động (${opts.durationSec.toFixed(1)}s) -> .mjpeg (${mjpegFps} FPS)`,
  };
}

export function buildAnim565Blob(frames: Uint8Array[], fps: number): Blob {
  if (frames.length === 0) {
    throw new Error("Không có frame nào để tạo file .anim565.");
  }
  for (let i = 0; i < frames.length; i++) {
    if (frames[i].byteLength !== RAW_FRAME_BYTES) {
      throw new Error(
        `Frame #${i} của .anim565 sai kích thước (${frames[i].byteLength}/${RAW_FRAME_BYTES} B).`
      );
    }
  }

  // RawAnimHeader packed đúng 14 byte: RGB5(4) + W(2) + H(2) + fps(1) + reserved(1) + frames(4)
  const header = new Uint8Array(ANIM_HEADER_BYTES);
  const view = new DataView(header.buffer);
  header.set([0x52, 0x47, 0x42, 0x35], 0);
  view.setUint16(4, SCREEN_W, true);
  view.setUint16(6, SCREEN_H, true);
  view.setUint8(8, clampFps(fps, 25, false));
  view.setUint8(9, 0);
  view.setUint32(10, frames.length, true);

  const parts: BlobPart[] = [
    toArrayBuffer(header),
    ...frames.map((frame) => toArrayBuffer(frame)),
  ];
  return new Blob(parts, { type: "application/octet-stream" });
}

export function buildMjpegBlob(jpegFrames: Uint8Array[]): Blob {
  if (jpegFrames.length === 0) {
    throw new Error("Không có frame JPEG nào để tạo file .mjpeg.");
  }
  return new Blob(
    jpegFrames.map((frame) => toArrayBuffer(frame)),
    { type: "video/x-motion-jpeg" }
  );
}

async function prepareRawMjpegBytes(
  rawBytes: Uint8Array,
  slug: string,
  opts?: PrepareMediaOptions
): Promise<PreparedSdMedia> {
  const maxFrameBytes = opts?.maxMjpegFrameBytes ?? MJPEG_MAX_FRAME_BYTES;
  const preferredQuality = opts?.jpegQuality ?? MJPEG_QUALITY;
  const fit = opts?.fit ?? "contain";
  const fps = clampFps(opts?.targetFps, 0, true);
  const safeSlug = toSafeSlug(slug);
  const sdPath = `/mjpeg/${safeSlug}.mjpeg`;

  const info = inspectMjpegBytes(rawBytes, maxFrameBytes);
  if (info.frames.length === 0) {
    throw new Error("File .mjpeg/.mjpg không chứa frame JPEG hợp lệ (FF D8 ... FF D9).");
  }

  // Nếu mọi frame đã đúng 320x240 hoặc 240x320 và <= maxFrameBytes -> gửi thẳng
  if (!info.hasOversizedFrame && !info.hasNonNativeDimensions) {
    return {
      blob: buildMjpegBlob(info.frames.map((f) => f.bytes)),
      decision: {
        format: "mjpeg",
        sdPath,
        fps,
        frameCount: info.frames.length,
        maxFrameBytes: info.maxFrameBytes,
        reason: `MJPEG hợp lệ (${info.width}×${info.height}, ${info.frames.length} frame, max ${Math.ceil(
          info.maxFrameBytes / 1024
        )} KB) -> giữ nguyên`,
      },
    };
  }

  // Ngược lại tự re-encode từng frame để không vượt trần SRAM và khớp kích thước
  opts?.onStage?.(
    `Đang chuẩn hóa ${info.frames.length} frame MJPEG xuống <= ${Math.round(
      maxFrameBytes / 1024
    )} KB...`
  );
  const outFrames: Uint8Array[] = [];
  let maxOut = 0;

  for (let i = 0; i < info.frames.length; i++) {
    const f = info.frames[i];
    const isPortrait = f.height > f.width && f.width > 0;
    const tw = isPortrait ? SCREEN_H : SCREEN_W;
    const th = isPortrait ? SCREEN_W : SCREEN_H;
    const canvas = await decodeJpegBytesToCanvas(f.bytes, fit, tw, th);
    const encoded = await encodeJpegWithinLimit(canvas, preferredQuality, maxFrameBytes);
    if (encoded.byteLength > maxOut) maxOut = encoded.byteLength;
    outFrames.push(encoded);
    opts?.onProgress?.(i + 1, info.frames.length);
  }

  return {
    blob: buildMjpegBlob(outFrames),
    decision: {
      format: "mjpeg",
      sdPath,
      fps,
      frameCount: outFrames.length,
      maxFrameBytes: maxOut,
      reason: `Đã chuẩn hóa ${outFrames.length} frame MJPEG (max ${Math.ceil(maxOut / 1024)} KB)`,
    },
  };
}

/**
 * Chuyển đổi / xác thực mọi định dạng đầu vào thành Blob chuẩn cho firmware ESP32-S3.
 */
export async function prepareMediaForEsp32Sd(
  source: File | string,
  opts?: PrepareMediaOptions
): Promise<PreparedSdMedia> {
  if (source instanceof File) {
    assertUploadSizeWithin5Mb(source);
  }

  const fit = opts?.fit ?? "contain";
  const maxFrameBytes = opts?.maxMjpegFrameBytes ?? MJPEG_MAX_FRAME_BYTES;
  const preferredQuality = Math.max(0.15, Math.min(0.92, opts?.jpegQuality ?? MJPEG_QUALITY));
  const isFile = source instanceof File;
  const lowerName = isFile ? source.name.toLowerCase() : source.toLowerCase();
  const slug =
    opts?.slug ||
    (isFile ? source.name.replace(/\.[^.]+$/, "") : "boot_url");
  const safeSlug = toSafeSlug(slug);

  // 1. File .565 đã xuất sẵn
  if (isFile && lowerName.endsWith(".565")) {
    const bytes = new Uint8Array(await source.arrayBuffer());
    if (bytes.byteLength !== RAW_FRAME_BYTES) {
      throw new Error(
        `File .565 phải chính xác ${RAW_FRAME_BYTES} byte (320×240 RGB565), thực tế ${bytes.byteLength} byte.`
      );
    }
    return {
      blob: new Blob([toArrayBuffer(bytes)], { type: "application/octet-stream" }),
      decision: {
        format: "rgb565",
        sdPath: `/media/${safeSlug}.565`,
        fps: 0,
        frameCount: 1,
        reason: "File .565 hợp lệ (153,600 B) -> nạp thẳng xuống SD",
      },
    };
  }

  // 2. File .anim565 đã xuất sẵn
  if (isFile && lowerName.endsWith(".anim565")) {
    const bytes = new Uint8Array(await source.arrayBuffer());
    const info = inspectAnim565Bytes(bytes);
    const fps = clampFps(opts?.targetFps && opts.targetFps > 0 ? opts.targetFps : info.fps, info.fps, false);
    return {
      blob: new Blob([toArrayBuffer(bytes)], { type: "application/octet-stream" }),
      decision: {
        format: "anim565",
        sdPath: `/media/${safeSlug}.anim565`,
        fps,
        frameCount: info.frames,
        reason: `File .anim565 hợp lệ (${info.width}×${info.height}, ${info.frames} frame, ${fps} FPS)`,
      },
    };
  }

  // 3. File hoặc URL .mjpeg / .mjpg
  const isMjpegSource = /\.(mjpeg|mjpg)(\?|$)/i.test(lowerName) ||
    (isFile && source.type.toLowerCase() === "video/x-motion-jpeg");
  if (isMjpegSource) {
    let rawBytes: Uint8Array;
    if (isFile) {
      rawBytes = new Uint8Array(await source.arrayBuffer());
    } else {
      opts?.onStage?.("Đang tải file MJPEG từ URL...");
      const res = await fetch(source);
      if (!res.ok) throw new Error(`Không tải được MJPEG từ URL (HTTP ${res.status}).`);
      rawBytes = new Uint8Array(await res.arrayBuffer());
    }
    return prepareRawMjpegBytes(rawBytes, safeSlug, opts);
  }

  // 4. GIF động -> mặc định .mjpeg (hoặc .anim565 nếu forceAnim565 = true)
  if (isFile && (source.type === "image/gif" || lowerName.endsWith(".gif"))) {
    opts?.onStage?.("Đang tách frame GIF...");
    const gifFrames = await decodeGifFrames(source, fit, 90, opts?.targetFps && opts.targetFps > 0 ? opts.targetFps : 10);
    if (gifFrames.length === 0) throw new Error("Không tách được frame từ GIF.");

    const durationSec = gifFrames.reduce((sum, f) => sum + f.delayMs, 0) / 1000;
    const naturalFps = durationSec > 0 ? Math.round(gifFrames.length / durationSec) : 10;
    const desiredFps = opts?.targetFps !== undefined ? opts.targetFps : naturalFps;

    const decision = decideSdMediaFormat({
      kind: "animation",
      durationSec,
      targetFps: desiredFps,
      slug: safeSlug,
      forceAnim565: opts?.forceAnim565,
    });

    if (decision.format === "anim565") {
      opts?.onStage?.(`Đang chuyển ${gifFrames.length} frame GIF sang .anim565...`);
      const rgbFrames: Uint8Array[] = [];
      for (let i = 0; i < gifFrames.length; i++) {
        const ctx = gifFrames[i].canvas.getContext("2d", { willReadFrequently: true });
        const rgba = ctx
          ? ctx.getImageData(0, 0, SCREEN_W, SCREEN_H).data
          : new Uint8ClampedArray(SCREEN_W * SCREEN_H * 4);
        rgbFrames.push(rgbaToRgb565(rgba));
        opts?.onProgress?.(i + 1, gifFrames.length);
      }
      return {
        blob: buildAnim565Blob(rgbFrames, decision.fps),
        decision: { ...decision, frameCount: rgbFrames.length },
      };
    }

    opts?.onStage?.(`Đang nén ${gifFrames.length} frame GIF sang .mjpeg (<= ${Math.round(maxFrameBytes / 1024)} KB/frame)...`);
    const jpegFrames: Uint8Array[] = [];
    let maxOut = 0;
    for (let i = 0; i < gifFrames.length; i++) {
      const encoded = await encodeJpegWithinLimit(gifFrames[i].canvas, preferredQuality, maxFrameBytes);
      if (encoded.byteLength > maxOut) maxOut = encoded.byteLength;
      jpegFrames.push(encoded);
      opts?.onProgress?.(i + 1, gifFrames.length);
    }

    return {
      blob: buildMjpegBlob(jpegFrames),
      decision: {
        ...decision,
        frameCount: jpegFrames.length,
        maxFrameBytes: maxOut,
        reason: `${decision.reason} (max ${Math.ceil(maxOut / 1024)} KB/frame)`,
      },
    };
  }

  // 5. Ảnh tĩnh / video thường (MP4, WebM, MOV, M4V, PNG, JPG, WebP)
  const objectUrl = isFile ? URL.createObjectURL(source) : null;
  const url = objectUrl ?? (source as string);
  const isVideo = isFile
    ? source.type.startsWith("video/")
    : /\.(mp4|webm|mov|m4v)(\?|$)/i.test(url);

  const canvas = document.createElement("canvas");
  canvas.width = SCREEN_W;
  canvas.height = SCREEN_H;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    throw new Error("Không tạo được Canvas 2D.");
  }

  try {
    if (!isVideo) {
      const img = new Image();
      if (!isFile) img.crossOrigin = "anonymous";
      img.src = url;
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error("Không tải được ảnh."));
      });

      const decision = decideSdMediaFormat({
        kind: "image",
        durationSec: 0,
        slug: safeSlug,
        preferJpgForImage: opts?.preferJpgForImage,
      });

      drawFittedToCanvas(ctx, img, img.naturalWidth || SCREEN_W, img.naturalHeight || SCREEN_H, fit);

      if (decision.format === "jpg") {
        const jpgBytes = await encodeJpegWithinLimit(canvas, 0.85, MAX_JPEG_FILE_BYTES);
        return {
          blob: new Blob([toArrayBuffer(jpgBytes)], { type: "image/jpeg" }),
          decision: { ...decision, frameCount: 1, maxFrameBytes: jpgBytes.byteLength },
        };
      }

      const rgba = ctx.getImageData(0, 0, SCREEN_W, SCREEN_H).data;
      return {
        blob: new Blob([toArrayBuffer(rgbaToRgb565(rgba))], { type: "application/octet-stream" }),
        decision: { ...decision, frameCount: 1 },
      };
    }

    const video = document.createElement("video");
    if (!isFile) video.crossOrigin = "anonymous";
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    video.src = url;

    await new Promise<void>((resolve, reject) => {
      video.onloadedmetadata = () => resolve();
      video.onerror = () => reject(new Error("Không tải được video."));
    });

    const rawDuration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 4;
    const durationSec = Math.min(rawDuration, opts?.maxVideoSec ?? 20);
    const desiredFps = opts?.targetFps !== undefined ? opts.targetFps : 12;
    const extractFps = desiredFps > 0 ? Math.min(30, desiredFps) : 15;

    const decision = decideSdMediaFormat({
      kind: "animation",
      durationSec,
      targetFps: desiredFps,
      slug: safeSlug,
      forceAnim565: opts?.forceAnim565,
    });

    const totalFrames = Math.max(1, Math.min(240, Math.ceil(durationSec * extractFps)));
    const rgbFrames: Uint8Array[] = [];
    const jpgFrames: Uint8Array[] = [];
    let maxOut = 0;

    opts?.onStage?.(
      decision.format === "anim565"
        ? `Đang chuyển ${totalFrames} frame video sang .anim565...`
        : `Đang nén ${totalFrames} frame video sang .mjpeg (<= ${Math.round(maxFrameBytes / 1024)} KB/frame)...`
    );

    for (let i = 0; i < totalFrames; i++) {
      const t = Math.min(Math.max(0, durationSec - 0.01), i / extractFps);
      video.currentTime = t;
      await new Promise<void>((resolve) => {
        const timer = window.setTimeout(() => {
          video.onseeked = null;
          resolve();
        }, 600);
        video.onseeked = () => {
          window.clearTimeout(timer);
          video.onseeked = null;
          resolve();
        };
      });

      drawFittedToCanvas(ctx, video, video.videoWidth || SCREEN_W, video.videoHeight || SCREEN_H, fit);
      if (decision.format === "anim565") {
        const rgba = ctx.getImageData(0, 0, SCREEN_W, SCREEN_H).data;
        rgbFrames.push(rgbaToRgb565(rgba));
      } else {
        const encoded = await encodeJpegWithinLimit(canvas, preferredQuality, maxFrameBytes);
        if (encoded.byteLength > maxOut) maxOut = encoded.byteLength;
        jpgFrames.push(encoded);
      }
      opts?.onProgress?.(i + 1, totalFrames);
    }

    if (decision.format === "anim565") {
      return {
        blob: buildAnim565Blob(rgbFrames, decision.fps),
        decision: { ...decision, frameCount: rgbFrames.length },
      };
    }
    return {
      blob: buildMjpegBlob(jpgFrames),
      decision: {
        ...decision,
        frameCount: jpgFrames.length,
        maxFrameBytes: maxOut,
        reason: `${decision.reason} (max ${Math.ceil(maxOut / 1024)} KB/frame)`,
      },
    };
  } finally {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }
}

const isSdPutLine = (prefix: string) => (line: string) => {
  const trimmed = line.trim();
  return trimmed.startsWith(prefix) || trimmed.startsWith("ERROR:");
};

export async function uploadBlobToEsp32Sd(
  serial: SerialChannel,
  blob: Blob,
  sdPath: string,
  onProgress?: (sent: number, total: number) => void
): Promise<void> {
  const safePath = normalizeSdMediaPath(sdPath);
  const enc = new TextEncoder();
  const total = blob.size;
  if (total <= 0) {
    throw new Error(`File rỗng, không thể ghi xuống SD (${safePath}).`);
  }

  const run = async () => {
    onProgress?.(0, total);
    const buf = new Uint8Array(await blob.arrayBuffer());

    const ready = (
      await writeAndWaitLine(
        serial,
        enc.encode(`SD_PUT_BEGIN|${safePath}|${total}\n`),
        20000,
        isSdPutLine("SD_PUT_READY")
      )
    ).trim();

    if (!ready.startsWith("SD_PUT_READY")) {
      throw new Error(`SD_PUT_BEGIN lỗi (${safePath}): ${ready}`);
    }

    let offset = 0;
    let chunkIndex = 0;
    let fileClosedByFirmware = false;
    let midChunkDirty = false;

    try {
      while (offset < total) {
        const len = Math.min(SD_CHUNK_SIZE, total - offset);
        const chunkHeader = enc.encode(`SD_PUT_CHUNK|${len}\n`);
        const payload = buf.subarray(offset, offset + len);

        const ackPromise = serial.readLine(45000, isSdPutLine("SD_CHUNK_OK"));
        let ack = "";
        try {
          // Không gửi lại header SD_PUT_CHUNK nếu đang ghi dở payload để tránh lệch stream nhị phân
          midChunkDirty = true;
          await serial.write(chunkHeader);
          await serial.write(payload);
          ack = (await ackPromise).trim();
          midChunkDirty = false;
        } catch (err) {
          void ackPromise.catch(() => undefined);
          const reason = err instanceof Error ? err.message : String(err);
          if (
            reason.includes("ERROR:SD_CHUNK_TIMEOUT") ||
            reason.includes("ERROR:SD_WRITE") ||
            reason.includes("ERROR:SD_CHUNK_STATE")
          ) {
            fileClosedByFirmware = true;
          }
          throw new Error(
            `SD_PUT_CHUNK lỗi tại chunk #${chunkIndex} (${offset}/${total} B, ${safePath}): ${reason}`
          );
        }

        if (!ack.startsWith("SD_CHUNK_OK")) {
          if (
            ack.startsWith("ERROR:SD_CHUNK_TIMEOUT") ||
            ack.startsWith("ERROR:SD_WRITE") ||
            ack.startsWith("ERROR:SD_CHUNK_STATE")
          ) {
            fileClosedByFirmware = true;
          }
          throw new Error(
            `SD_PUT_CHUNK lỗi tại chunk #${chunkIndex} (${offset}/${total} B, ${safePath}): ${ack}`
          );
        }

        offset += len;
        chunkIndex++;
        onProgress?.(offset, total);
        await sleep(2);
      }

      const done = (
        await writeAndWaitLine(
          serial,
          enc.encode("SD_PUT_END\n"),
          30000,
          isSdPutLine("SD_PUT_OK")
        )
      ).trim();

      if (!done.startsWith("SD_PUT_OK")) {
        throw new Error(`SD_PUT_END lỗi (${safePath}): ${done}`);
      }

      const match = done.match(/^SD_PUT_OK:(\d+)\/(\d+)$/);
      if (match) {
        const received = Number(match[1]);
        const expected = Number(match[2]);
        if (received !== total || expected !== total) {
          throw new Error(
            `Kích thước file không khớp: ESP32 ghi ${received}/${expected} B, trình duyệt gửi ${total} B.`
          );
        }
      }
    } catch (error) {
      if (!fileClosedByFirmware && !midChunkDirty) {
        await serial.write(enc.encode("SD_PUT_END\n")).catch(() => undefined);
      }
      throw error;
    }
  };

  if (serial.runExclusive) {
    await serial.runExclusive(run);
  } else {
    await run();
  }
}

async function sendMediaCommand(
  serial: SerialChannel,
  command: string,
  responsePrefix: string,
  timeoutMs = 10000
): Promise<{ ok: boolean; raw: string }> {
  try {
    const raw = (
      await writeAndWaitLine(serial, command, timeoutMs, isSdPutLine(responsePrefix))
    ).trim();
    return { ok: raw.startsWith(responsePrefix), raw };
  } catch (err) {
    return { ok: false, raw: err instanceof Error ? err.message : String(err) };
  }
}

export async function ingestMediaToEsp32Sd(
  serial: SerialChannel,
  source: File | string,
  opts?: IngestMediaOptions
): Promise<MediaDecision> {
  const prepared = await prepareMediaForEsp32Sd(source, opts);
  const { blob, decision } = prepared;
  const safePath = normalizeSdMediaPath(decision.sdPath);
  decision.sdPath = safePath;

  opts?.onStage?.(`Đang ghi ${safePath} (${(blob.size / 1024).toFixed(1)} KB) xuống thẻ SD...`);
  await uploadBlobToEsp32Sd(serial, blob, safePath, opts?.onProgress);

  if (opts?.playAfterUpload === false) {
    return { ...decision, playOk: true, playMessage: `Đã ghi ${safePath} xuống SD.` };
  }

  let res: { ok: boolean; raw: string };
  if (decision.format === "rgb565") {
    res = await sendMediaCommand(serial, `MEDIA_RAW|${safePath}\n`, "MEDIA_RAW_OK");
  } else if (decision.format === "jpg") {
    res = await sendMediaCommand(serial, `MEDIA_IMG|${safePath}\n`, "MEDIA_IMG_OK");
  } else if (decision.format === "anim565") {
    res = await sendMediaCommand(
      serial,
      `MEDIA_ANIM|${safePath}|${decision.fps}\n`,
      "MEDIA_ANIM_OK"
    );
  } else {
    res = await sendMediaCommand(
      serial,
      `MEDIA_PLAY|${safePath}|${decision.fps}\n`,
      "MEDIA_PLAY_OK"
    );
  }

  return {
    ...decision,
    playOk: res.ok,
    playMessage: res.ok
      ? `Đã nạp & phát ${safePath}`
      : `Đã ghi ${safePath} nhưng ESP32 không phát được (${res.raw}).`,
  };
}