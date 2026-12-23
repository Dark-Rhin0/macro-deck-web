// MediaLibrary.tsx
"use client";

import { useEffect, useRef, useState } from "react";
import {
  Image as ImageIcon,
  Film,
  Upload,
  Trash2,
  Play,
  Pause,
  Square,
  Maximize2,
  FileImage,
  HardDrive,
  Search,
  Send,
  Download,
  AlertCircle,
  CheckCircle2,
  Clock,
  CloudSun,
} from "lucide-react";
import { macroDeckSerial, type ConnectionStatus } from "@/lib/macroDeckSerial";
import {
  ANIM_HEADER_BYTES,
  decodeGifFrames,
  decodeJpegBytesToCanvas,
  decodeRgb565ToCanvas,
  drawFittedToCanvas,
  encodeJpegWithinLimit,
  extractMjpegFrames,
  FileTooLargeError,
  ingestMediaToEsp32Sd,
  inspectAnim565Bytes,
  inspectMjpegBytes,
  MAX_UPLOAD_BYTES,
  MJPEG_MAX_FRAME_BYTES,
  prepareMediaForEsp32Sd,
  RAW_FRAME_BYTES,
  type SerialChannel,
} from "@/lib/sdMediaPipeline";

type MediaType = "image" | "gif" | "video" | "mjpeg" | "raw565" | "anim565";
type FitMode = "contain" | "cover" | "fill" | "none";

type MediaItem = {
  id: string;
  name: string;
  type: MediaType;
  mimeType: string;
  size: number;
  width: number;
  height: number;
  createdAt: number;
  blob: Blob;
};

const DB_NAME = "macro-deck-media-db";
const DB_VERSION = 1;
const STORE_NAME = "media";
const MAX_RECOMMENDED_SIZE = 2 * 1024 * 1024;
const TARGET_WIDTH = 320;
const TARGET_HEIGHT = 240;
const UNCONVERTIBLE_URL_RE = /\.(mp4|webm|mov|m4v|gif|png|webp)(\?|$)/i;

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    const timer = window.setTimeout(() => {
      reject(new Error("IndexedDB timed out. Close duplicate tabs and retry."));
    }, 5000);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: "id" });
      }
    };
    request.onblocked = () => {
      window.clearTimeout(timer);
      reject(new Error("IndexedDB is blocked by another tab. Close other tabs and retry."));
    };
    request.onsuccess = () => {
      window.clearTimeout(timer);
      resolve(request.result);
    };
    request.onerror = () => {
      window.clearTimeout(timer);
      reject(request.error ?? new Error("Failed to open IndexedDB."));
    };
  });
}

async function getAllMedia(): Promise<MediaItem[]> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readonly");
    const req = tx.objectStore(STORE_NAME).getAll();
    req.onsuccess = () => {
      const items = req.result as MediaItem[];
      resolve(items.sort((a, b) => b.createdAt - a.createdAt));
    };
    req.onerror = () => reject(req.error);
    tx.oncomplete = () => db.close();
  });
}

async function saveMedia(item: MediaItem): Promise<void> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    tx.objectStore(STORE_NAME).put(item);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

async function deleteMedia(id: string): Promise<void> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    tx.objectStore(STORE_NAME).delete(id);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function isAnimatedType(type: MediaType): boolean {
  return type === "gif" || type === "video" || type === "mjpeg" || type === "anim565";
}

function sanitizeSlugFromName(name: string): string {
  return (
    name
      .replace(/^(?:\/(?:media|mjpeg))?\//i, "")
      .replace(/\.[^.]+$/, "")
      .replace(/[^a-zA-Z0-9_-]/g, "_")
      .replace(/_{2,}/g, "_")
      .replace(/^[._-]+/, "") || "item"
  );
}

function buildDefaultSdPath(
  name: string,
  type: MediaType,
  preferJpg: boolean,
  forceAnim565: boolean
): string {
  const slug = sanitizeSlugFromName(name);
  if (type === "raw565") return `/media/${slug}.565`;
  if (type === "anim565") return `/media/${slug}.anim565`;
  if (type === "mjpeg") return `/mjpeg/${slug}.mjpeg`;
  if (type === "image") return `/media/${slug}.${preferJpg ? "jpg" : "565"}`;
  return forceAnim565 ? `/media/${slug}.anim565` : `/mjpeg/${slug}.mjpeg`;
}

function getImageDimensions(blob: Blob): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      resolve({ width: img.naturalWidth, height: img.naturalHeight });
      URL.revokeObjectURL(url);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Cannot read image dimensions."));
    };
    img.src = url;
  });
}

function getVideoDimensions(blob: Blob): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const video = document.createElement("video");
    video.preload = "metadata";
    video.onloadedmetadata = () => {
      resolve({
        width: video.videoWidth || TARGET_WIDTH,
        height: video.videoHeight || TARGET_HEIGHT,
      });
      URL.revokeObjectURL(url);
    };
    video.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Cannot read video dimensions."));
    };
    video.src = url;
  });
}

async function renderBlobToDisplayCanvas(
  blob: Blob,
  fit: FitMode,
  width = TARGET_WIDTH,
  height = TARGET_HEIGHT
): Promise<HTMLCanvasElement> {
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Không thể tải ảnh để gửi."));
      el.src = url;
    });
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Không thể tạo 2D canvas context.");
    drawFittedToCanvas(ctx, img, img.naturalWidth, img.naturalHeight, fit, width, height);
    return canvas;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function MediaPreview({ item, fit }: { item: MediaItem; fit: FitMode }) {
  const imageRef = useRef<HTMLImageElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [paused, setPaused] = useState(false);
  const [replayKey, setReplayKey] = useState(0);
  const [src, setSrc] = useState("");

  useEffect(() => {
    if (item.type === "raw565" || item.type === "anim565" || item.type === "mjpeg") {
      setSrc("");
      setPaused(false);
      return;
    }
    const url = URL.createObjectURL(item.blob);
    setSrc(url);
    setPaused(false);
    setReplayKey((v) => v + 1);
    return () => URL.revokeObjectURL(url);
  }, [item]);

  // Render preview trên canvas cho .565 / .anim565 / .mjpeg
  useEffect(() => {
    if (item.type !== "raw565" && item.type !== "anim565" && item.type !== "mjpeg") return;
    let cancelled = false;
    let timerId: number | null = null;

    const render = async () => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const bytes = new Uint8Array(await item.blob.arrayBuffer());
      if (cancelled) return;

      if (item.type === "raw565") {
        const frame = decodeRgb565ToCanvas(bytes, TARGET_WIDTH, TARGET_HEIGHT);
        canvas.width = TARGET_WIDTH;
        canvas.height = TARGET_HEIGHT;
        canvas.getContext("2d")?.drawImage(frame, 0, 0);
        return;
      }

      if (item.type === "anim565") {
        const info = inspectAnim565Bytes(bytes);
        canvas.width = info.width;
        canvas.height = info.height;
        const ctx = canvas.getContext("2d");
        let idx = 0;
        const drawNext = () => {
          if (cancelled || !ctx) return;
          const start = ANIM_HEADER_BYTES + idx * info.frameBytes;
          const slice = bytes.subarray(start, start + info.frameBytes);
          const frame = decodeRgb565ToCanvas(slice, info.width, info.height);
          ctx.drawImage(frame, 0, 0);
          idx = (idx + 1) % info.frames;
          if (!paused && info.frames > 1) {
            timerId = window.setTimeout(drawNext, Math.max(20, Math.round(1000 / info.fps)));
          }
        };
        drawNext();
        return;
      }

      const frames = extractMjpegFrames(bytes);
      if (frames.length === 0) return;
      canvas.width = TARGET_WIDTH;
      canvas.height = TARGET_HEIGHT;
      const ctx = canvas.getContext("2d");
      let idx = 0;
      const drawNext = async () => {
        if (cancelled || !ctx) return;
        try {
          const frameCanvas = await decodeJpegBytesToCanvas(frames[idx].bytes, fit, TARGET_WIDTH, TARGET_HEIGHT);
          if (!cancelled) ctx.drawImage(frameCanvas, 0, 0);
        } catch {
          // Bỏ qua frame lỗi
        }
        idx = (idx + 1) % frames.length;
        if (!cancelled && !paused && frames.length > 1) {
          timerId = window.setTimeout(() => void drawNext(), 100);
        }
      };
      void drawNext();
    };

    void render().catch(() => {});
    return () => {
      cancelled = true;
      if (timerId !== null) window.clearTimeout(timerId);
    };
  }, [item, fit, paused]);

  function pauseGif() {
    const img = imageRef.current;
    const canvas = canvasRef.current;
    if (!img || !canvas || !img.naturalWidth || !img.naturalHeight) return;
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    canvas.getContext("2d")?.drawImage(img, 0, 0);
    setPaused(true);
  }

  function resumeGif() {
    setPaused(false);
    setReplayKey((v) => v + 1);
  }

  const objectFit =
    fit === "contain" ? "contain" : fit === "cover" ? "cover" : fit === "fill" ? "fill" : "none";
  const isCanvasOnly =
    item.type === "raw565" || item.type === "anim565" || item.type === "mjpeg";

  return (
    <div className="relative flex aspect-[4/3] w-full items-center justify-center overflow-hidden bg-[#0b0b0b]">
      {isCanvasOnly ? (
        <canvas ref={canvasRef} className="h-full w-full" style={{ objectFit }} />
      ) : src && item.type === "video" ? (
        <video
          key={replayKey}
          src={src}
          controls
          autoPlay
          loop
          muted
          playsInline
          className="h-full w-full"
          style={{ objectFit }}
        />
      ) : (
        src && (
          <>
            <img
              key={replayKey}
              ref={imageRef}
              src={src}
              alt={item.name}
              className={`h-full w-full ${fit === "none" ? "max-h-full max-w-full" : ""}`}
              style={{ objectFit, display: paused ? "none" : "block" }}
            />
            <canvas
              ref={canvasRef}
              className="h-full w-full"
              style={{ objectFit, display: paused ? "block" : "none" }}
            />
          </>
        )
      )}

      {(item.type === "gif" || item.type === "mjpeg" || item.type === "anim565") && (
        <button
          type="button"
          onClick={
            item.type === "gif"
              ? paused
                ? resumeGif
                : pauseGif
              : () => setPaused((p) => !p)
          }
          className="absolute bottom-3 right-3 flex items-center gap-2 rounded-full border border-[#4d4d4d] bg-[#121212]/90 px-3 py-2 text-[10px] text-[#fafafa] transition hover:border-[#3ecf8e]"
        >
          {paused ? <Play size={12} /> : <Pause size={12} />}
          {paused ? "Play" : "Pause"}
        </button>
      )}
    </div>
  );
}

export default function MediaLibrary() {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const streamCancelRef = useRef(false);

  const [items, setItems] = useState<MediaItem[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [fit, setFit] = useState<FitMode>("contain");
  const [preferJpgForImage, setPreferJpgForImage] = useState(false);
  const [forceAnim565, setForceAnim565] = useState(false);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<"all" | "image" | "gif" | "video">("all");
  const [loading, setLoading] = useState(true);
  const [importing, setImporting] = useState(false);
  const [sending, setSending] = useState(false);
  const [streaming, setStreaming] = useState(false);
  const [savingSd, setSavingSd] = useState(false);
  const [sdProgress, setSdProgress] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>(() =>
    macroDeckSerial.getStatus()
  );

  const [webUrl, setWebUrl] = useState("");
  const [sdPath, setSdPath] = useState("/mjpeg/clip.mjpeg");
  const [sdFps, setSdFps] = useState(15); // 0 = free-run mặc định kiểu CYD
  const [downloading, setDownloading] = useState(false);

  const isConnected = connectionStatus === "connected";
  const busy = sending || streaming || savingSd || downloading;
  const maxUploadLabel = formatBytes(MAX_UPLOAD_BYTES);

  useEffect(() => {
    setConnectionStatus(macroDeckSerial.getStatus());
    const offStatus = macroDeckSerial.on("status", (nextStatus) => {
      setConnectionStatus(nextStatus);
      if (nextStatus !== "connected") {
        streamCancelRef.current = true;
        setStreaming(false);
      }
    });
    const offLine = macroDeckSerial.on("line", (line) => {
      console.log("[ESP32]", line);
    });
    return () => {
      streamCancelRef.current = true;
      offStatus();
      offLine();
    };
  }, []);

  useEffect(() => {
    let active = true;
    getAllMedia()
      .then((result) => {
        if (!active) return;
        setItems(result);
        if (result.length > 0) setSelectedId(result[0].id);
      })
      .catch((err) => {
        if (active) {
          setError(err instanceof Error ? err.message : "Unable to load local media library.");
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const selectedItem = items.find((item) => item.id === selectedId) ?? null;

  useEffect(() => {
    if (!selectedItem) return;
    setSdPath(
      buildDefaultSdPath(selectedItem.name, selectedItem.type, preferJpgForImage, forceAnim565)
    );
  }, [selectedItem, preferJpgForImage, forceAnim565]);

  const filteredItems = items.filter((item) => {
    const matchesSearch = item.name.toLowerCase().includes(search.toLowerCase());
    if (!matchesSearch) return false;
    if (filter === "all") return true;
    if (filter === "image") return item.type === "image" || item.type === "raw565";
    if (filter === "gif") return item.type === "gif";
    return item.type === "video" || item.type === "mjpeg" || item.type === "anim565";
  });

  const totalSize = items.reduce((sum, item) => sum + item.size, 0);

  function createSerialChannel(): SerialChannel {
    return {
      write: (data) => macroDeckSerial.writeRaw(data),
      readLine: (timeoutMs, predicate) => macroDeckSerial.waitForLine(timeoutMs, predicate),
      runExclusive: (fn) => macroDeckSerial.runExclusiveSerial(fn),
    };
  }

  async function handleImport(event: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? []);
    if (files.length === 0) return;

    setError("");
    setNotice("");
    setImporting(true);

    const imported: MediaItem[] = [];
    const warnings: string[] = [];
    const rejectedLarge: string[] = [];
    const skipped: string[] = [];

    try {
      for (const file of files) {
        if (file.size > MAX_UPLOAD_BYTES) {
          rejectedLarge.push(`${file.name} (${formatBytes(file.size)})`);
          continue;
        }

        const mime = file.type.toLowerCase();
        const lowerName = file.name.toLowerCase();
        const isRaw565 = lowerName.endsWith(".565");
        const isAnim565 = lowerName.endsWith(".anim565");
        const isMjpeg =
          lowerName.endsWith(".mjpeg") ||
          lowerName.endsWith(".mjpg") ||
          mime === "video/x-motion-jpeg";
        const isImage = ["image/png", "image/jpeg", "image/webp"].includes(mime);
        const isGif = mime === "image/gif" || lowerName.endsWith(".gif");
        const isVideo = !isMjpeg && mime.startsWith("video/");

        if (!isRaw565 && !isAnim565 && !isMjpeg && !isImage && !isGif && !isVideo) {
          skipped.push(file.name);
          continue;
        }

        try {
          let type: MediaType;
          let width = TARGET_WIDTH;
          let height = TARGET_HEIGHT;
          let storedMime = file.type || "application/octet-stream";

          if (isRaw565) {
            if (file.size !== RAW_FRAME_BYTES) {
              warnings.push(`${file.name} (file .565 phải đúng ${RAW_FRAME_BYTES} B)`);
              continue;
            }
            type = "raw565";
          } else if (isAnim565) {
            const bytes = new Uint8Array(await file.arrayBuffer());
            const info = inspectAnim565Bytes(bytes);
            type = "anim565";
            width = info.width;
            height = info.height;
          } else if (isMjpeg) {
            const bytes = new Uint8Array(await file.arrayBuffer());
            const info = inspectMjpegBytes(bytes, MJPEG_MAX_FRAME_BYTES);
            if (info.frames.length === 0) {
              warnings.push(`${file.name} (không có frame JPEG FF D8...FF D9 hợp lệ)`);
              continue;
            }
            if (info.hasOversizedFrame || info.hasNonNativeDimensions) {
              warnings.push(
                `${file.name} (max ${Math.ceil(info.maxFrameBytes / 1024)} KB, ${info.width}×${info.height} -> sẽ tự chuẩn hóa khi nạp/xuất SD)`
              );
            }
            type = "mjpeg";
            storedMime = "video/x-motion-jpeg";
            width = info.width || TARGET_WIDTH;
            height = info.height || TARGET_HEIGHT;
          } else if (isVideo) {
            const dims = await getVideoDimensions(file);
            type = "video";
            storedMime = file.type || "video/mp4";
            width = dims.width;
            height = dims.height;
          } else {
            const dims = await getImageDimensions(file);
            type = isGif ? "gif" : "image";
            storedMime = file.type || (isGif ? "image/gif" : "image/jpeg");
            width = dims.width;
            height = dims.height;
          }

          const item: MediaItem = {
            id: crypto.randomUUID(),
            name: file.name,
            type,
            mimeType: storedMime,
            size: file.size,
            width,
            height,
            createdAt: Date.now(),
            blob: file,
          };

          await saveMedia(item);
          imported.push(item);
        } catch (e) {
          skipped.push(`${file.name}${e instanceof Error ? ` (${e.message})` : ""}`);
        }
      }

      if (imported.length > 0) {
        setItems((prev) => [...imported, ...prev].sort((a, b) => b.createdAt - a.createdAt));
        setSelectedId(imported[0].id);
        setNotice(
          `Đã nhập ${imported.length} file.${warnings.length ? ` Lưu ý: ${warnings.join(" | ")}` : ""}`
        );
      } else if (warnings.length > 0) {
        setError(warnings.join(" | "));
      }

      const errorParts: string[] = [];
      if (rejectedLarge.length > 0) {
        errorParts.push(`File vượt quá ${maxUploadLabel}: ${rejectedLarge.join(", ")}`);
      }
      if (skipped.length > 0) {
        errorParts.push(`Bỏ qua file lỗi/không hỗ trợ: ${skipped.join(", ")}`);
      }
      if (errorParts.length > 0) {
        setError((prev) => (prev ? `${prev} | ${errorParts.join(" | ")}` : errorParts.join(" | ")));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Import failed.");
    } finally {
      setImporting(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  async function handleDelete(id: string) {
    const item = items.find((entry) => entry.id === id);
    if (!item) return;
    if (!window.confirm(`Delete "${item.name}" from your library?`)) return;
    try {
      await deleteMedia(id);
      const next = items.filter((entry) => entry.id !== id);
      setItems(next);
      if (selectedId === id) setSelectedId(next[0]?.id ?? null);
      setNotice("Media deleted.");
      setError("");
    } catch {
      setError("Could not delete this media file.");
    }
  }

  async function handleSendToDevice(item: MediaItem) {
    if (!isConnected) {
      setError("ESP32-S3 is not connected. Open Device Connection first.");
      return;
    }

    streamCancelRef.current = true;
    setStreaming(false);
    setError("");
    setNotice("");
    setSending(true);

    try {
      await macroDeckSerial.setMediaMode();

      if (item.type === "raw565") {
        const bytes = new Uint8Array(await item.blob.arrayBuffer());
        await macroDeckSerial.sendRgb565Buffer(bytes, TARGET_WIDTH, TARGET_HEIGHT);
      } else if (item.type === "anim565") {
        const bytes = new Uint8Array(await item.blob.arrayBuffer());
        const info = inspectAnim565Bytes(bytes);
        const first = decodeRgb565ToCanvas(
          bytes.subarray(ANIM_HEADER_BYTES, ANIM_HEADER_BYTES + info.frameBytes),
          info.width,
          info.height
        );
        await macroDeckSerial.sendCanvasJpegFrame(first, 0.72);
      } else if (item.type === "mjpeg") {
        const bytes = new Uint8Array(await item.blob.arrayBuffer());
        const frames = extractMjpegFrames(bytes);
        if (frames.length === 0) throw new Error("Không tách được frame JPEG từ .mjpeg.");
        const canvas = await decodeJpegBytesToCanvas(frames[0].bytes, fit, TARGET_WIDTH, TARGET_HEIGHT);
        await macroDeckSerial.sendCanvasJpegFrame(canvas, 0.72);
      } else if (item.type === "video") {
        const url = URL.createObjectURL(item.blob);
        try {
          const video = document.createElement("video");
          video.src = url;
          video.muted = true;
          video.playsInline = true;
          await new Promise<void>((resolve, reject) => {
            video.onloadeddata = () => resolve();
            video.onerror = () => reject(new Error("Cannot load video frame."));
          });
          const canvas = document.createElement("canvas");
          canvas.width = TARGET_WIDTH;
          canvas.height = TARGET_HEIGHT;
          const ctx = canvas.getContext("2d");
          if (!ctx) throw new Error("Cannot create 2D context.");
          drawFittedToCanvas(ctx, video, video.videoWidth, video.videoHeight, fit);
          await macroDeckSerial.sendCanvasJpegFrame(canvas, 0.72);
        } finally {
          URL.revokeObjectURL(url);
        }
      } else {
        const canvas = await renderBlobToDisplayCanvas(item.blob, fit, TARGET_WIDTH, TARGET_HEIGHT);
        await macroDeckSerial.sendCanvasJpegFrame(canvas, 0.72);
      }

      setNotice(`Sent "${item.name}" to ESP32-S3 display.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to send media frame.");
    } finally {
      setSending(false);
    }
  }

  async function handleStreamAnimated(item: MediaItem) {
    if (!isConnected) {
      setError("ESP32-S3 is not connected.");
      return;
    }
    if (!isAnimatedType(item.type)) {
      await handleSendToDevice(item);
      return;
    }

    setError("");
    setNotice("Preparing frames...");
    streamCancelRef.current = false;
    setStreaming(true);
    macroDeckSerial.setAutoReplyReqTime(false);
    macroDeckSerial.setKeepalivePaused(true);

    try {
      await macroDeckSerial.setMediaMode();
      const maxJpeg = macroDeckSerial.getMaxJpegBytes();

      if (item.type === "mjpeg") {
        const bytes = new Uint8Array(await item.blob.arrayBuffer());
        const frames = extractMjpegFrames(bytes);
        if (frames.length === 0) throw new Error("File .mjpeg không hợp lệ.");
        const safeFrames: Uint8Array[] = [];
        for (const f of frames) {
          if (f.length <= maxJpeg && f.width === TARGET_WIDTH && f.height === TARGET_HEIGHT) {
            safeFrames.push(f.bytes);
          } else {
            const c = await decodeJpegBytesToCanvas(f.bytes, fit, TARGET_WIDTH, TARGET_HEIGHT);
            safeFrames.push(await encodeJpegWithinLimit(c, 0.52, maxJpeg));
          }
        }
        setNotice(`Streaming MJPEG (${safeFrames.length} frames)...`);
        let i = 0;
        while (!streamCancelRef.current && macroDeckSerial.getStatus() === "connected") {
          await macroDeckSerial.sendJpegBuffer(safeFrames[i], 6000);
          i = (i + 1) % safeFrames.length;
        }
      } else if (item.type === "anim565") {
        const bytes = new Uint8Array(await item.blob.arrayBuffer());
        const info = inspectAnim565Bytes(bytes);
        setNotice(`Streaming .anim565 (${info.frames} frames)...`);
        let i = 0;
        while (!streamCancelRef.current && macroDeckSerial.getStatus() === "connected") {
          const start = ANIM_HEADER_BYTES + i * info.frameBytes;
          const canvas = decodeRgb565ToCanvas(
            bytes.subarray(start, start + info.frameBytes),
            info.width,
            info.height
          );
          await macroDeckSerial.sendCanvasJpegFrame(canvas, 0.52, 6000);
          i = (i + 1) % info.frames;
        }
      } else if (item.type === "gif") {
        const frames = await decodeGifFrames(item.blob, fit, 120, 60);
        setNotice(`Playing GIF (${frames.length} frames)...`);
        const durations = frames.map((f) => Math.max(20, f.delayMs || 100));
        const totalDuration = durations.reduce((s, d) => s + d, 0);
        const starts: number[] = [];
        let acc = 0;
        for (const d of durations) {
          starts.push(acc);
          acc += d;
        }
        const t0 = performance.now();
        let lastSent = -1;
        while (!streamCancelRef.current && macroDeckSerial.getStatus() === "connected") {
          const elapsed = (performance.now() - t0) % totalDuration;
          let due = durations.length - 1;
          for (let i = 0; i < starts.length; i++) {
            if (elapsed >= starts[i]) due = i;
            else break;
          }
          if (due !== lastSent) {
            await macroDeckSerial.sendCanvasJpegFrame(frames[due].canvas, 0.52, 6000);
            lastSent = due;
          } else {
            await new Promise((r) => setTimeout(r, 5));
          }
        }
      } else {
        const url = URL.createObjectURL(item.blob);
        const video = document.createElement("video");
        video.src = url;
        video.muted = true;
        video.loop = true;
        video.playsInline = true;
        await video.play();

        const canvas = document.createElement("canvas");
        canvas.width = TARGET_WIDTH;
        canvas.height = TARGET_HEIGHT;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("Cannot create 2D context.");

        setNotice("Streaming at maximum throughput...");
        try {
          while (!streamCancelRef.current && macroDeckSerial.getStatus() === "connected") {
            await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
            drawFittedToCanvas(ctx, video, video.videoWidth, video.videoHeight, fit);
            await macroDeckSerial.sendCanvasJpegFrame(canvas, 0.52, 6000);
          }
        } finally {
          video.pause();
          URL.revokeObjectURL(url);
        }
      }
      setNotice("Stopped live media stream.");
    } catch (err) {
      if (!streamCancelRef.current) {
        setError(err instanceof Error ? err.message : "Animated playback failed.");
      }
    } finally {
      streamCancelRef.current = true;
      setStreaming(false);
      macroDeckSerial.setKeepalivePaused(false);
      macroDeckSerial.setAutoReplyReqTime(true);
    }
  }

  async function handleSaveItemToSdAndBoot(item: MediaItem) {
    if (!isConnected) {
      setError("ESP32-S3 is not connected.");
      return;
    }

    streamCancelRef.current = true;
    setStreaming(false);
    setError("");
    setNotice("");
    setSavingSd(true);
    setSdProgress(0);
    macroDeckSerial.setAutoReplyReqTime(false);
    macroDeckSerial.setKeepalivePaused(true);

    try {
      const serial = createSerialChannel();
      const file = new File([item.blob], item.name, {
        type: item.mimeType || item.blob.type || "application/octet-stream",
      });
      const slug = sanitizeSlugFromName(sdPath || item.name);

      const decision = await ingestMediaToEsp32Sd(serial, file, {
        slug,
        fit,
        targetFps: sdFps,
        forceAnim565,
        preferJpgForImage,
        onStage: (msg) => setNotice(msg),
        onProgress: (sent, total) => {
          setSdProgress(total > 0 ? Math.round((sent / total) * 100) : 0);
        },
      });

      setSdPath(decision.sdPath);
      if (decision.playOk === false) {
        setError(decision.playMessage || `Đã ghi ${decision.sdPath} nhưng phát thất bại.`);
      } else {
        setNotice(`Saved & booted ${decision.sdPath} — ${decision.reason}`);
      }
    } catch (err) {
      setError(
        err instanceof FileTooLargeError || err instanceof Error
          ? err.message
          : "Failed to save media to SD."
      );
    } finally {
      macroDeckSerial.setKeepalivePaused(false);
      macroDeckSerial.setAutoReplyReqTime(true);
      setSavingSd(false);
      setSdProgress(null);
    }
  }

  async function handleExportConvertedForSd(item: MediaItem) {
    setError("");
    setNotice("Đang chuẩn hóa file cho thẻ SD...");
    try {
      const file = new File([item.blob], item.name, {
        type: item.mimeType || item.blob.type || "application/octet-stream",
      });
      const slug = sanitizeSlugFromName(sdPath || item.name);
      const { blob, decision } = await prepareMediaForEsp32Sd(file, {
        slug,
        fit,
        targetFps: sdFps,
        forceAnim565,
        preferJpgForImage,
        onStage: (msg) => setNotice(msg),
      });

      const fileName = decision.sdPath.split("/").pop() || "output.mjpeg";
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = fileName;
      anchor.click();
      URL.revokeObjectURL(url);
      setNotice(`Đã xuất ${fileName} (${formatBytes(blob.size)}) — ${decision.reason}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Xuất file thất bại.");
    }
  }

  async function handleSaveUrlToSdAndBoot() {
    if (!isConnected) {
      setError("ESP32-S3 is not connected.");
      return;
    }
    const trimmed = webUrl.trim();
    if (!trimmed) {
      setError("Enter a media URL first.");
      return;
    }

    streamCancelRef.current = true;
    setStreaming(false);
    setError("");
    setNotice("");
    setSavingSd(true);
    setSdProgress(0);
    macroDeckSerial.setAutoReplyReqTime(false);
    macroDeckSerial.setKeepalivePaused(true);

    try {
      const serial = createSerialChannel();
      const slug = sanitizeSlugFromName(sdPath || "boot_url");
      const decision = await ingestMediaToEsp32Sd(serial, trimmed, {
        slug,
        fit,
        targetFps: sdFps,
        forceAnim565,
        preferJpgForImage,
        onStage: (msg) => setNotice(msg),
        onProgress: (sent, total) => {
          setSdProgress(total > 0 ? Math.round((sent / total) * 100) : 0);
        },
      });
      setSdPath(decision.sdPath);
      if (decision.playOk === false) {
        setError(decision.playMessage || `Đã ghi ${decision.sdPath} nhưng phát thất bại.`);
      } else {
        setNotice(`Saved & booted ${decision.sdPath} — ${decision.reason}`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to ingest URL to SD.");
    } finally {
      macroDeckSerial.setKeepalivePaused(false);
      macroDeckSerial.setAutoReplyReqTime(true);
      setSavingSd(false);
      setSdProgress(null);
    }
  }

  async function handleDownloadWebToSd() {
    if (!isConnected) {
      setError("ESP32-S3 is not connected.");
      return;
    }
    const cleanUrl = webUrl.trim();
    const cleanPath = sdPath.trim();
    if (UNCONVERTIBLE_URL_RE.test(cleanUrl) || UNCONVERTIBLE_URL_RE.test(cleanPath)) {
      setError(
        "MEDIA_DL ghi thẳng file gốc xuống SD không convert. Hãy dùng nút 'Save SD & Boot' cho .mp4/.webm/.gif/.png/.webp."
      );
      return;
    }
    if (!/\.(mjpeg|mjpg|jpg|jpeg|565|anim565)$/i.test(cleanPath)) {
      setError("Đường dẫn SD cho MEDIA_DL phải có đuôi .mjpeg, .jpg, .565 hoặc .anim565.");
      return;
    }

    setError("");
    setNotice(
      /^http:\/\//i.test(cleanUrl)
        ? "Đang tải (lưu ý: firmware dùng WiFiClientSecure nên nên dùng https://)..."
        : "Đang yêu cầu ESP32-S3 tải trực tiếp về SD..."
    );
    setDownloading(true);
    try {
      const ack = await macroDeckSerial.downloadMediaToSd(cleanUrl, cleanPath);
      setNotice(ack.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to download media to SD.");
    } finally {
      setDownloading(false);
    }
  }

  async function handlePlayFromSd() {
    if (!isConnected) return;
    streamCancelRef.current = true;
    setStreaming(false);
    setError("");
    setSending(true);
    try {
      const lower = sdPath.trim().toLowerCase();
      let ack;
      if (lower.endsWith(".565")) {
        ack = await macroDeckSerial.playMediaRaw(sdPath);
      } else if (lower.endsWith(".anim565")) {
        ack = await macroDeckSerial.playMediaAnim(sdPath, sdFps);
      } else if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) {
        ack = await macroDeckSerial.playMediaImage(sdPath);
      } else {
        ack = await macroDeckSerial.playMediaVideo(sdPath, sdFps);
      }
      setNotice(ack.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to play media from SD.");
    } finally {
      setSending(false);
    }
  }

  async function handleSwitchDashboard(mode: "clock" | "weather") {
    streamCancelRef.current = true;
    setStreaming(false);
    if (!isConnected) {
      setError("ESP32-S3 is not connected. Open Device Connection first.");
      return;
    }
    setError("");
    setNotice("");
    try {
      if (mode === "weather") {
        await macroDeckSerial.switchToWeatherDashboard();
        setNotice("Switched ESP32-S3 to Weather dashboard.");
      } else {
        await macroDeckSerial.switchToClockDashboard();
        setNotice("Switched ESP32-S3 back to Clock dashboard.");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to switch dashboard.");
    }
  }

  return (
    <div className="mx-auto w-full max-w-[1440px]">
      {/* HEADER */}
      <div className="mb-7 flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#898989]">
            ASSET MANAGEMENT
          </div>
          <h1 className="text-[25px] font-normal tracking-tight text-[#fafafa]">Media Library</h1>
          <p className="mt-1.5 text-xs text-[#898989]">
            Import images, GIFs, short videos or pre-built .mjpeg/.565/.anim565 (max{" "}
            {maxUploadLabel}). Auto-converts to firmware-ready format (MJPEG &le;{" "}
            {Math.round(MJPEG_MAX_FRAME_BYTES / 1024)} KB/frame).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`rounded-full border px-3 py-1.5 text-[10px] ${
              isConnected
                ? "border-[#3ecf8e]/50 text-[#3ecf8e]"
                : "border-[#393939] text-[#898989]"
            }`}
          >
            {isConnected ? "ESP32-S3 Connected" : "Device Offline"}
          </span>

          {streaming && (
            <button
              type="button"
              onClick={() => {
                streamCancelRef.current = true;
                setStreaming(false);
              }}
              className="md-button-ghost text-[11px]"
            >
              <Square size={13} />
              Stop stream
            </button>
          )}

          <button
            type="button"
            onClick={() => void handleSwitchDashboard("clock")}
            disabled={!isConnected}
            className="md-button-ghost text-[11px]"
          >
            <Clock size={13} />
            Time
          </button>

          <button
            type="button"
            onClick={() => void handleSwitchDashboard("weather")}
            disabled={!isConnected}
            className="md-button-ghost text-[11px]"
          >
            <CloudSun size={13} />
            Weather
          </button>

          <input
            id="media-file-input"
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif,video/mp4,video/webm,video/quicktime,.mjpeg,.mjpg,.565,.anim565"
            multiple
            disabled={importing}
            onChange={handleImport}
            className="sr-only"
          />

          <label
            htmlFor="media-file-input"
            className={`md-button-primary cursor-pointer text-[11px] ${
              importing ? "pointer-events-none opacity-60" : ""
            }`}
          >
            <Upload size={14} />
            {importing ? "Importing..." : "Import media"}
          </label>
        </div>
      </div>

      {/* STATUS MESSAGES */}
      {error && (
        <div className="mb-4 flex items-start gap-2 rounded-lg border border-[#704747] bg-[#2b1c1c] px-4 py-3 text-xs text-[#e2aaaa]">
          <AlertCircle size={15} className="mt-0.5 shrink-0" />
          {error}
        </div>
      )}
      {notice && (
        <div className="mb-4 flex items-center gap-2 rounded-lg border border-[#285b43] bg-[#17271f] px-4 py-3 text-xs text-[#3ecf8e]">
          <CheckCircle2 size={15} />
          <span>
            {notice}
            {savingSd && sdProgress !== null ? ` (${sdProgress}%)` : ""}
          </span>
        </div>
      )}

      {/* WEB -> SD BAR */}
      <div className="mb-5 rounded-xl border border-[#2e2e2e] bg-[#121212] p-4">
        <div className="mb-2 text-[10px] font-medium tracking-[0.12em] text-[#898989]">
          WEB URL &rarr; SD CARD (FPS = 0 LÀ FREE-RUN MAX TỐC ĐỘ)
        </div>
        <div className="grid grid-cols-1 gap-2 md:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_90px_auto_auto_auto]">
          <input
            value={webUrl}
            onChange={(e) => setWebUrl(e.target.value)}
            placeholder="https://example.com/clip.mjpeg hoặc photo.jpg"
            className="md-input text-xs"
          />
          <input
            value={sdPath}
            onChange={(e) => setSdPath(e.target.value)}
            placeholder="/mjpeg/clip.mjpeg"
            className="md-input text-xs"
          />
          <input
            type="number"
            min={0}
            max={60}
            value={sdFps}
            onChange={(e) => {
              const v = Number(e.target.value);
              setSdFps(Number.isFinite(v) ? Math.max(0, Math.min(60, Math.round(v))) : 0);
            }}
            className="md-input text-xs"
            title="FPS (0 = free-run max tốc độ kiểu CYD)"
          />
          <button
            type="button"
            onClick={() => void handleSaveUrlToSdAndBoot()}
            disabled={!isConnected || busy}
            className="md-button-primary text-[10px]"
          >
            <HardDrive size={13} />
            {savingSd ? `${sdProgress ?? 0}%` : "Save SD & Boot"}
          </button>
          <button
            type="button"
            onClick={() => void handleDownloadWebToSd()}
            disabled={!isConnected || busy}
            className="md-button-ghost text-[10px]"
          >
            <Download size={13} />
            {downloading ? "Downloading..." : "Download SD"}
          </button>
          <button
            type="button"
            onClick={() => void handlePlayFromSd()}
            disabled={!isConnected || busy}
            className="md-button-ghost text-[10px]"
          >
            <Film size={13} />
            Play SD
          </button>
        </div>
      </div>

      {/* STORAGE SUMMARY */}
      <div className="mb-5 grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="rounded-lg border border-[#2e2e2e] bg-[#121212] p-4">
          <div className="flex items-center gap-2 text-[10px] text-[#898989]">
            <FileImage size={14} />
            TOTAL FILES
          </div>
          <div className="mt-2 text-xl text-[#fafafa]">{items.length}</div>
          <div className="mt-1 text-[10px] text-[#898989]">Images, GIFs &amp; clips</div>
        </div>
        <div className="rounded-lg border border-[#2e2e2e] bg-[#121212] p-4">
          <div className="flex items-center gap-2 text-[10px] text-[#898989]">
            <HardDrive size={14} />
            LOCAL STORAGE
          </div>
          <div className="mt-2 text-xl text-[#fafafa]">{formatBytes(totalSize)}</div>
          <div className="mt-1 text-[10px] text-[#898989]">IndexedDB cache</div>
        </div>
        <div className="rounded-lg border border-[#2e2e2e] bg-[#121212] p-4">
          <div className="flex items-center gap-2 text-[10px] text-[#898989]">
            <Film size={14} />
            ANIMATIONS &amp; VIDEO
          </div>
          <div className="mt-2 text-xl text-[#fafafa]">
            {items.filter((item) => isAnimatedType(item.type)).length}
          </div>
          <div className="mt-1 text-[10px] text-[#898989]">GIF, MJPEG, ANIM565 &amp; MP4</div>
        </div>
      </div>

      {/* MAIN WORKSPACE */}
      <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(320px,0.9fr)]">
        <section className="min-w-0 rounded-xl border border-[#2e2e2e] bg-[#121212]">
          <div className="border-b border-[#2e2e2e] p-4">
            <div className="mb-4 flex items-center justify-between">
              <div>
                <h2 className="text-sm font-medium text-[#fafafa]">Your media</h2>
                <p className="mt-1 text-[10px] text-[#898989]">Stored locally in this browser.</p>
              </div>
              <span className="text-[10px] text-[#898989]">{filteredItems.length} FILES</span>
            </div>
            <div className="flex flex-col gap-2 sm:flex-row">
              <div className="relative min-w-0 flex-1">
                <Search
                  size={14}
                  className="absolute left-3 top-1/2 -translate-y-1/2 text-[#898989]"
                />
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search media..."
                  className="md-input pl-9 text-xs"
                />
              </div>
              <select
                value={filter}
                onChange={(e) => setFilter(e.target.value as typeof filter)}
                className="md-input w-full text-xs sm:w-[130px]"
              >
                <option value="all">All files</option>
                <option value="image">Images &amp; .565</option>
                <option value="gif">GIFs</option>
                <option value="video">Video &amp; MJPEG</option>
              </select>
            </div>
          </div>

          <div className="max-h-[620px] min-h-[280px] overflow-y-auto p-3">
            {loading ? (
              <div className="flex min-h-[260px] items-center justify-center text-xs text-[#898989]">
                Loading media library...
              </div>
            ) : filteredItems.length === 0 ? (
              <div className="flex min-h-[260px] flex-col items-center justify-center text-center">
                <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-xl border border-[#393939] bg-[#242424] text-[#898989]">
                  <ImageIcon size={21} />
                </div>
                <div className="text-xs text-[#fafafa]">
                  {items.length === 0 ? "Your library is empty" : "No matching media"}
                </div>
                <p className="mt-1 max-w-[260px] text-[10px] leading-5 text-[#898989]">
                  Import PNG, JPG, WEBP, GIF, MP4/WEBM, .mjpeg/.mjpg, .565 or .anim565.
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                {filteredItems.map((item) => (
                  <MediaThumbnail
                    key={item.id}
                    item={item}
                    active={selectedId === item.id}
                    onClick={() => setSelectedId(item.id)}
                  />
                ))}
              </div>
            )}
          </div>
        </section>

        {/* PREVIEW & CONTROLS */}
        <section className="min-w-0 rounded-xl border border-[#2e2e2e] bg-[#121212] p-4">
          <div className="mb-4 flex items-center justify-between">
            <div>
              <h2 className="text-sm font-medium text-[#fafafa]">Media preview</h2>
              <p className="mt-1 text-[10px] text-[#898989]">Target display: 320 &times; 240 pixels.</p>
            </div>
            <Maximize2 size={15} className="text-[#898989]" />
          </div>

          {selectedItem ? (
            <>
              <div className="overflow-hidden rounded-lg border border-[#393939] bg-[#0b0b0b] p-2">
                <MediaPreview item={selectedItem} fit={fit} />
              </div>

              <div className="mt-4">
                <div className="truncate text-xs font-medium text-[#fafafa]">{selectedItem.name}</div>
                <div className="mt-2 flex flex-wrap gap-2">
                  <span className="rounded-full border border-[#393939] px-2.5 py-1 text-[9px] text-[#b4b4b4]">
                    {selectedItem.type.toUpperCase()}
                  </span>
                  <span className="rounded-full border border-[#393939] px-2.5 py-1 text-[9px] text-[#b4b4b4]">
                    {formatBytes(selectedItem.size)}
                  </span>
                  <span className="rounded-full border border-[#393939] px-2.5 py-1 text-[9px] text-[#b4b4b4]">
                    {selectedItem.width} &times; {selectedItem.height}
                  </span>
                </div>
              </div>

              {selectedItem.size > MAX_RECOMMENDED_SIZE && (
                <div className="mt-4 flex items-start gap-2 rounded-lg border border-[#66552f] bg-[#292417] p-3 text-[10px] leading-5 text-[#d6c18b]">
                  <AlertCircle size={14} className="mt-0.5 shrink-0" />
                  File &gt; 2 MB. Nên nạp định dạng .mjpeg xuống thẻ SD để phát mượt.
                </div>
              )}

              <div className="mt-5 border-t border-[#2e2e2e] pt-4">
                <div className="mb-2 text-[10px] font-medium tracking-[0.12em] text-[#898989]">
                  IMAGE FITTING
                </div>
                <div className="grid grid-cols-4 gap-1.5">
                  {[
                    { id: "contain" as FitMode, label: "Fit" },
                    { id: "cover" as FitMode, label: "Fill" },
                    { id: "fill" as FitMode, label: "Stretch" },
                    { id: "none" as FitMode, label: "Original" },
                  ].map((opt) => (
                    <button
                      type="button"
                      key={opt.id}
                      onClick={() => setFit(opt.id)}
                      className={`rounded-md border px-1 py-2 text-[9px] transition ${
                        fit === opt.id
                          ? "border-[#3ecf8e] bg-[#3ecf8e]/[0.07] text-[#3ecf8e]"
                          : "border-[#393939] text-[#898989] hover:text-[#fafafa]"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              {(selectedItem.type === "image" ||
                selectedItem.type === "gif" ||
                selectedItem.type === "video") && (
                <div className="mt-4 border-t border-[#2e2e2e] pt-4">
                  <div className="mb-2 text-[10px] font-medium tracking-[0.12em] text-[#898989]">
                    SD OUTPUT FORMAT
                  </div>
                  {selectedItem.type === "image" ? (
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        onClick={() => setPreferJpgForImage(false)}
                        className={`rounded-md border px-2 py-2 text-[9px] transition ${
                          !preferJpgForImage
                            ? "border-[#3ecf8e] bg-[#3ecf8e]/[0.07] text-[#3ecf8e]"
                            : "border-[#393939] text-[#898989] hover:text-[#fafafa]"
                        }`}
                      >
                        .565 RAW (153.6 KB)
                      </button>
                      <button
                        type="button"
                        onClick={() => setPreferJpgForImage(true)}
                        className={`rounded-md border px-2 py-2 text-[9px] transition ${
                          preferJpgForImage
                            ? "border-[#3ecf8e] bg-[#3ecf8e]/[0.07] text-[#3ecf8e]"
                            : "border-[#393939] text-[#898989] hover:text-[#fafafa]"
                        }`}
                      >
                        .jpg (MEDIA_IMG &le;1MB)
                      </button>
                    </div>
                  ) : (
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        onClick={() => setForceAnim565(false)}
                        className={`rounded-md border px-2 py-2 text-[9px] transition ${
                          !forceAnim565
                            ? "border-[#3ecf8e] bg-[#3ecf8e]/[0.07] text-[#3ecf8e]"
                            : "border-[#393939] text-[#898989] hover:text-[#fafafa]"
                        }`}
                      >
                        .mjpeg (&le;28 KB/frame)
                      </button>
                      <button
                        type="button"
                        onClick={() => setForceAnim565(true)}
                        className={`rounded-md border px-2 py-2 text-[9px] transition ${
                          forceAnim565
                            ? "border-[#3ecf8e] bg-[#3ecf8e]/[0.07] text-[#3ecf8e]"
                            : "border-[#393939] text-[#898989] hover:text-[#fafafa]"
                        }`}
                      >
                        .anim565 (header 14 B)
                      </button>
                    </div>
                  )}
                </div>
              )}

              <div className="mt-5 border-t border-[#2e2e2e] pt-4">
                <div className="mb-3 text-[10px] font-medium tracking-[0.12em] text-[#898989]">
                  FILE INFORMATION
                </div>
                <div className="space-y-2 text-[10px]">
                  <InfoRow label="File type" value={selectedItem.mimeType} />
                  <InfoRow
                    label="Dimensions"
                    value={`${selectedItem.width} × ${selectedItem.height} px`}
                  />
                  <InfoRow label="File size" value={formatBytes(selectedItem.size)} />
                  <InfoRow label="Target SD path" value={sdPath} />
                  <InfoRow
                    label="Imported"
                    value={new Date(selectedItem.createdAt).toLocaleString("vi-VN")}
                  />
                </div>
              </div>

              <div className="mt-5 flex flex-col gap-2 border-t border-[#2e2e2e] pt-4">
                <button
                  type="button"
                  onClick={() => void handleSaveItemToSdAndBoot(selectedItem)}
                  disabled={!isConnected || busy}
                  className="md-button-primary w-full justify-center text-[11px]"
                >
                  <HardDrive size={13} />
                  {savingSd ? `Saving to SD (${sdProgress ?? 0}%)...` : "Save to SD & auto-boot"}
                </button>

                <button
                  type="button"
                  onClick={() => void handleSendToDevice(selectedItem)}
                  disabled={!isConnected || busy}
                  className="md-button-ghost w-full justify-center text-[11px]"
                >
                  <Send size={13} />
                  {sending ? "Sending to ESP32..." : "Send frame to ESP32"}
                </button>

                {isAnimatedType(selectedItem.type) && (
                  <button
                    type="button"
                    onClick={() => void handleStreamAnimated(selectedItem)}
                    disabled={!isConnected || busy}
                    className="md-button-ghost w-full justify-center text-[11px]"
                  >
                    <Play size={13} />
                    {streaming ? "Streaming..." : "Stream over USB"}
                  </button>
                )}

                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => void handleSwitchDashboard("clock")}
                    disabled={!isConnected}
                    className="md-button-ghost justify-center text-[10px]"
                  >
                    <Clock size={13} />
                    Back to Time
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSwitchDashboard("weather")}
                    disabled={!isConnected}
                    className="md-button-ghost justify-center text-[10px]"
                  >
                    <CloudSun size={13} />
                    Back to Weather
                  </button>
                </div>

                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => void handleExportConvertedForSd(selectedItem)}
                    disabled={busy}
                    className="md-button-ghost flex-1 text-[10px]"
                  >
                    <Download size={13} />
                    Export for SD
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDelete(selectedItem.id)}
                    className="flex flex-1 items-center justify-center gap-2 rounded-full border border-[#704747] px-3 py-2 text-[10px] text-[#d99b9b] transition hover:bg-[#2b1c1c]"
                  >
                    <Trash2 size={13} />
                    Delete
                  </button>
                </div>
              </div>
            </>
          ) : (
            <div className="flex aspect-[4/3] flex-col items-center justify-center rounded-lg border border-dashed border-[#393939] bg-[#0b0b0b] text-center">
              <ImageIcon size={24} className="mb-3 text-[#4d4d4d]" />
              <div className="text-xs text-[#898989]">Select a media file</div>
              <p className="mt-1 text-[10px] text-[#666666]">Your selected file will appear here.</p>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

function InfoRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-start justify-between gap-3">
      <span className="text-[#898989]">{label}</span>
      <span className="max-w-[65%] break-all text-right text-[#b4b4b4]">{value}</span>
    </div>
  );
}

function MediaThumbnail({
  item,
  active,
  onClick,
}: {
  item: MediaItem;
  active: boolean;
  onClick: () => void;
}) {
  const [src, setSrc] = useState("");
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const isCanvasOnly =
    item.type === "raw565" || item.type === "anim565" || item.type === "mjpeg";

  useEffect(() => {
    if (isCanvasOnly) {
      setSrc("");
      let cancelled = false;
      const draw = async () => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const bytes = new Uint8Array(await item.blob.arrayBuffer());
        if (cancelled) return;
        if (item.type === "raw565") {
          const c = decodeRgb565ToCanvas(bytes, TARGET_WIDTH, TARGET_HEIGHT);
          canvas.width = TARGET_WIDTH;
          canvas.height = TARGET_HEIGHT;
          canvas.getContext("2d")?.drawImage(c, 0, 0);
        } else if (item.type === "anim565") {
          const info = inspectAnim565Bytes(bytes);
          const c = decodeRgb565ToCanvas(
            bytes.subarray(ANIM_HEADER_BYTES, ANIM_HEADER_BYTES + info.frameBytes),
            info.width,
            info.height
          );
          canvas.width = info.width;
          canvas.height = info.height;
          canvas.getContext("2d")?.drawImage(c, 0, 0);
        } else {
          const frames = extractMjpegFrames(bytes);
          if (frames.length === 0) return;
          const c = await decodeJpegBytesToCanvas(frames[0].bytes, "contain", TARGET_WIDTH, TARGET_HEIGHT);
          if (cancelled) return;
          canvas.width = TARGET_WIDTH;
          canvas.height = TARGET_HEIGHT;
          canvas.getContext("2d")?.drawImage(c, 0, 0);
        }
      };
      void draw().catch(() => {});
      return () => {
        cancelled = true;
      };
    }

    const url = URL.createObjectURL(item.blob);
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [item, isCanvasOnly]);

  return (
    <button
      type="button"
      onClick={onClick}
      className={`group min-w-0 overflow-hidden rounded-lg border text-left transition ${
        active
          ? "border-[#3ecf8e] bg-[#3ecf8e]/[0.05]"
          : "border-[#2e2e2e] bg-[#181818] hover:border-[#4d4d4d]"
      }`}
    >
      <div className="relative aspect-[4/3] overflow-hidden bg-[#0b0b0b]">
        {isCanvasOnly ? (
          <canvas ref={canvasRef} className="h-full w-full object-contain" />
        ) : src && item.type === "video" ? (
          <video src={src} muted playsInline className="h-full w-full object-contain" />
        ) : (
          src && <img src={src} alt={item.name} className="h-full w-full object-contain" />
        )}

        <div className="absolute left-2 top-2 rounded bg-[#121212]/90 px-1.5 py-1 text-[8px] text-[#b4b4b4]">
          {item.type.toUpperCase()}
        </div>

        {isAnimatedType(item.type) && (
          <div className="absolute bottom-2 right-2 rounded-full bg-[#121212]/90 p-1.5 text-[#3ecf8e]">
            <Film size={11} />
          </div>
        )}
      </div>

      <div className="min-w-0 p-2.5">
        <div className="truncate text-[10px] text-[#fafafa]">{item.name}</div>
        <div className="mt-1 text-[9px] text-[#898989]">{formatBytes(item.size)}</div>
      </div>
    </button>
  );
}