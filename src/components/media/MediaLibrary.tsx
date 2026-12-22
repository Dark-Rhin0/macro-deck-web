"use client";

import { useEffect, useRef, useState } from "react";
import {
  Image as ImageIcon,
  Film,
  Upload,
  Trash2,
  Play,
  Pause,
  Maximize2,
  FileImage,
  HardDrive,
  Search,
  Send,
  AlertCircle,
  CheckCircle2,
  Clock,
} from "lucide-react";
import {
  macroDeckSerial,
  type ConnectionStatus,
} from "@/lib/macroDeckSerial";

type MediaType = "image" | "gif";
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
      reject(
        new Error("IndexedDB is blocked by another tab. Close other tabs and retry.")
      );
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
    const transaction = db.transaction(STORE_NAME, "readonly");
    const request = transaction.objectStore(STORE_NAME).getAll();

    request.onsuccess = () => {
      const items = request.result as MediaItem[];
      resolve(items.sort((a, b) => b.createdAt - a.createdAt));
    };

    request.onerror = () => reject(request.error);
    transaction.oncomplete = () => db.close();
  });
}

async function saveMedia(item: MediaItem): Promise<void> {
  const db = await openDatabase();

  return new Promise((resolve, reject) => {
    const transaction = db.transaction(STORE_NAME, "readwrite");

    transaction.objectStore(STORE_NAME).put(item);

    transaction.oncomplete = () => {
      db.close();
      resolve();
    };

    transaction.onerror = () => {
      db.close();
      reject(transaction.error);
    };
  });
}

async function deleteMedia(id: string): Promise<void> {
  const db = await openDatabase();

  return new Promise((resolve, reject) => {
    const transaction = db.transaction(STORE_NAME, "readwrite");

    transaction.objectStore(STORE_NAME).delete(id);

    transaction.oncomplete = () => {
      db.close();
      resolve();
    };

    transaction.onerror = () => {
      db.close();
      reject(transaction.error);
    };
  });
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;

  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }

  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function getImageDimensions(blob: Blob): Promise<{
  width: number;
  height: number;
}> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const image = new Image();

    image.onload = () => {
      resolve({
        width: image.naturalWidth,
        height: image.naturalHeight,
      });

      URL.revokeObjectURL(url);
    };

    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Cannot read image dimensions."));
    };

    image.src = url;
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

    ctx.fillStyle = "#000000";
    ctx.fillRect(0, 0, width, height);

    const iw = img.naturalWidth;
    const ih = img.naturalHeight;

    if (fit === "fill") {
      ctx.drawImage(img, 0, 0, width, height);
    } else if (fit === "none") {
      const dx = Math.round((width - iw) / 2);
      const dy = Math.round((height - ih) / 2);
      ctx.drawImage(img, dx, dy);
    } else if (fit === "cover") {
      const scale = Math.max(width / iw, height / ih);
      const sw = iw * scale;
      const sh = ih * scale;
      const dx = Math.round((width - sw) / 2);
      const dy = Math.round((height - sh) / 2);
      ctx.drawImage(img, dx, dy, sw, sh);
    } else {
      const scale = Math.min(width / iw, height / ih);
      const sw = iw * scale;
      const sh = ih * scale;
      const dx = Math.round((width - sw) / 2);
      const dy = Math.round((height - sh) / 2);
      ctx.drawImage(img, dx, dy, sw, sh);
    }

    return canvas;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function MediaPreview({
  item,
  fit,
}: {
  item: MediaItem;
  fit: FitMode;
}) {
  const imageRef = useRef<HTMLImageElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const [paused, setPaused] = useState(false);
  const [replayKey, setReplayKey] = useState(0);

  const [src, setSrc] = useState("");

  useEffect(() => {
    const url = URL.createObjectURL(item.blob);

    setSrc(url);
    setPaused(false);
    setReplayKey((value) => value + 1);

    return () => URL.revokeObjectURL(url);
  }, [item]);

  function pauseGif() {
    const image = imageRef.current;
    const canvas = canvasRef.current;

    if (!image || !canvas) return;

    if (image.naturalWidth === 0 || image.naturalHeight === 0) {
      return;
    }

    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;

    const context = canvas.getContext("2d");

    if (!context) return;

    context.drawImage(image, 0, 0);
    setPaused(true);
  }

  function resumeGif() {
    setPaused(false);
    setReplayKey((value) => value + 1);
  }

  const objectFit =
    fit === "contain"
      ? "contain"
      : fit === "cover"
        ? "cover"
        : fit === "fill"
          ? "fill"
          : "none";

  return (
    <div className="relative flex aspect-[4/3] w-full items-center justify-center overflow-hidden bg-[#0b0b0b]">
      {src && (
        <>
          <img
            key={replayKey}
            ref={imageRef}
            src={src}
            alt={item.name}
            className={`h-full w-full ${
              fit === "none" ? "max-h-full max-w-full" : ""
            }`}
            style={{
              objectFit,
              display: paused ? "none" : "block",
              imageRendering: "auto",
            }}
          />

          <canvas
            ref={canvasRef}
            className="h-full w-full"
            style={{
              objectFit,
              display: paused ? "block" : "none",
            }}
          />
        </>
      )}

      {item.type === "gif" && (
        <button
          type="button"
          onClick={paused ? resumeGif : pauseGif}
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

  const [items, setItems] = useState<MediaItem[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [fit, setFit] = useState<FitMode>("contain");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<"all" | MediaType>("all");
  const [loading, setLoading] = useState(true);
  const [importing, setImporting] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>(() =>
    macroDeckSerial.getStatus()
  );

  const isConnected = connectionStatus === "connected";

  useEffect(() => {
    const offStatus = macroDeckSerial.on("status", (nextStatus) => {
      setConnectionStatus(nextStatus);
    });

    return () => {
      offStatus();
    };
  }, []);

  useEffect(() => {
    let active = true;

    getAllMedia()
      .then((result) => {
        if (!active) return;

        setItems(result);

        if (result.length > 0) {
          setSelectedId(result[0].id);
        }
      })
      .catch((err) => {
        if (active) {
          setError(
            err instanceof Error
              ? err.message
              : "Unable to load the local media library."
          );
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, []);

  const selectedItem =
    items.find((item) => item.id === selectedId) ?? null;

  const filteredItems = items.filter((item) => {
    const matchesSearch = item.name
      .toLowerCase()
      .includes(search.toLowerCase());

    const matchesType =
      filter === "all" || item.type === filter;

    return matchesSearch && matchesType;
  });

  const totalSize = items.reduce((sum, item) => sum + item.size, 0);

  async function handleImport(
    event: React.ChangeEvent<HTMLInputElement>
  ) {
    const files = Array.from(event.target.files ?? []);

    if (files.length === 0) return;

    setError("");
    setNotice("");
    setImporting(true);

    const imported: MediaItem[] = [];
    const skipped: string[] = [];

    try {
      for (const file of files) {
        const mime = file.type.toLowerCase();
        const isImage = ["image/png", "image/jpeg", "image/webp"].includes(mime);
        const isGif = mime === "image/gif";

        if (!isImage && !isGif) {
          skipped.push(file.name);
          continue;
        }

        try {
          const dimensions = await getImageDimensions(file);

          const item: MediaItem = {
            id: crypto.randomUUID(),
            name: file.name,
            type: isGif ? "gif" : "image",
            mimeType: file.type || (isGif ? "image/gif" : "image/png"),
            size: file.size,
            width: dimensions.width,
            height: dimensions.height,
            createdAt: Date.now(),
            blob: file,
          };

          await saveMedia(item);
          imported.push(item);
        } catch {
          skipped.push(file.name);
        }
      }

      if (imported.length > 0) {
        setItems((previous) =>
          [...imported, ...previous].sort(
            (a, b) => b.createdAt - a.createdAt
          )
        );

        setSelectedId(imported[0].id);

        setNotice(
          `Imported ${imported.length} media file${imported.length > 1 ? "s" : ""}.`
        );
      }

      if (skipped.length > 0) {
        setError(
          imported.length === 0
            ? "No supported files found. Please select PNG, JPG, JPEG, WEBP or GIF."
            : `Skipped ${skipped.length} unsupported/corrupted file(s): ${skipped.join(", ")}`
        );
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Import failed. The file may be corrupted or browser storage may be full."
      );
    } finally {
      setImporting(false);

      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
    }
  }

  async function handleDelete(id: string) {
    const item = items.find((entry) => entry.id === id);

    if (!item) return;

    if (!window.confirm(`Delete "${item.name}" from your library?`)) {
      return;
    }

    try {
      await deleteMedia(id);

      const nextItems = items.filter((entry) => entry.id !== id);

      setItems(nextItems);

      if (selectedId === id) {
        setSelectedId(nextItems[0]?.id ?? null);
      }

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

    setError("");
    setNotice("");
    setSending(true);

    try {
      const canvas = await renderBlobToDisplayCanvas(
        item.blob,
        fit,
        TARGET_WIDTH,
        TARGET_HEIGHT
      );
      await macroDeckSerial.setMediaMode();
      await macroDeckSerial.sendCanvasFrame(canvas);
      setNotice(
        item.type === "gif"
          ? `Sent first frame of "${item.name}" to ESP32-S3 display.`
          : `Sent "${item.name}" to ESP32-S3 display.`
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Failed to send media frame to ESP32-S3."
      );
    } finally {
      setSending(false);
    }
  }

  async function handleBackToClock() {
    if (!isConnected) {
      setError("ESP32-S3 is not connected. Open Device Connection first.");
      return;
    }

    setError("");
    setNotice("");
    setSending(true);

    try {
      await macroDeckSerial.setDashboardMode();
      setNotice("Switched ESP32-S3 back to clock dashboard.");
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Failed to switch back to dashboard."
      );
    } finally {
      setSending(false);
    }
  }

  function handleExport(item: MediaItem) {
    const url = URL.createObjectURL(item.blob);
    const anchor = document.createElement("a");

    anchor.href = url;
    anchor.download = item.name;
    anchor.click();

    URL.revokeObjectURL(url);
  }

  return (
    <div className="mx-auto w-full max-w-[1440px]">
      {/* HEADER */}
      <div className="mb-7 flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#898989]">
            ASSET MANAGEMENT
          </div>

          <h1 className="text-[25px] font-normal tracking-tight text-[#fafafa]">
            Media Library
          </h1>

          <p className="mt-1.5 text-xs text-[#898989]">
            Manage images and animations for your device display.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <span
            className={`rounded-full border px-3 py-1.5 text-[10px] ${
              isConnected
                ? "border-[#3ecf8e]/50 text-[#3ecf8e]"
                : "border-[#393939] text-[#898989]"
            }`}
          >
            {isConnected ? "ESP32-S3 Connected" : "Device Offline"}
          </span>

          <button
            type="button"
            onClick={() => void handleBackToClock()}
            disabled={!isConnected || sending}
            className="md-button-ghost text-[11px]"
          >
            <Clock size={13} />
            Clock mode
          </button>

          <input
            id="media-file-input"
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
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
          {notice}
        </div>
      )}

      {/* STORAGE SUMMARY */}
      <div className="mb-5 grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="rounded-lg border border-[#2e2e2e] bg-[#121212] p-4">
          <div className="flex items-center gap-2 text-[10px] text-[#898989]">
            <FileImage size={14} />
            TOTAL FILES
          </div>

          <div className="mt-2 text-xl text-[#fafafa]">
            {items.length}
          </div>

          <div className="mt-1 text-[10px] text-[#898989]">
            Images and animations
          </div>
        </div>

        <div className="rounded-lg border border-[#2e2e2e] bg-[#121212] p-4">
          <div className="flex items-center gap-2 text-[10px] text-[#898989]">
            <HardDrive size={14} />
            LOCAL STORAGE
          </div>

          <div className="mt-2 text-xl text-[#fafafa]">
            {formatBytes(totalSize)}
          </div>

          <div className="mt-1 text-[10px] text-[#898989]">
            Total media file size
          </div>
        </div>

        <div className="rounded-lg border border-[#2e2e2e] bg-[#121212] p-4">
          <div className="flex items-center gap-2 text-[10px] text-[#898989]">
            <Film size={14} />
            GIF ANIMATIONS
          </div>

          <div className="mt-2 text-xl text-[#fafafa]">
            {items.filter((item) => item.type === "gif").length}
          </div>

          <div className="mt-1 text-[10px] text-[#898989]">
            Animated files
          </div>
        </div>
      </div>

      {/* MAIN WORKSPACE */}
      <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(320px,0.9fr)]">
        {/* LIBRARY */}
        <section className="min-w-0 rounded-xl border border-[#2e2e2e] bg-[#121212]">
          <div className="border-b border-[#2e2e2e] p-4">
            <div className="mb-4 flex items-center justify-between">
              <div>
                <h2 className="text-sm font-medium text-[#fafafa]">
                  Your media
                </h2>

                <p className="mt-1 text-[10px] text-[#898989]">
                  Stored locally in this browser.
                </p>
              </div>

              <span className="text-[10px] text-[#898989]">
                {filteredItems.length} FILES
              </span>
            </div>

            <div className="flex flex-col gap-2 sm:flex-row">
              <div className="relative min-w-0 flex-1">
                <Search
                  size={14}
                  className="absolute left-3 top-1/2 -translate-y-1/2 text-[#898989]"
                />

                <input
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="Search media..."
                  className="md-input pl-9 text-xs"
                />
              </div>

              <select
                value={filter}
                onChange={(event) =>
                  setFilter(event.target.value as "all" | MediaType)
                }
                className="md-input w-full text-xs sm:w-[120px]"
              >
                <option value="all">All files</option>
                <option value="image">Images</option>
                <option value="gif">GIFs</option>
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
                  {items.length === 0
                    ? "Your library is empty"
                    : "No matching media"}
                </div>

                <p className="mt-1 max-w-[220px] text-[10px] leading-5 text-[#898989]">
                  Import PNG, JPG, JPEG, WEBP or GIF files to start building your media library.
                </p>

                {items.length === 0 && (
                  <label
                    htmlFor="media-file-input"
                    className="mt-4 cursor-pointer text-[11px] text-[#3ecf8e] hover:underline"
                  >
                    Import your first file
                  </label>
                )}
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                {filteredItems.map((item) => {
                  const active = selectedId === item.id;
                  return (
                    <MediaThumbnail
                      key={item.id}
                      item={item}
                      active={active}
                      onClick={() => setSelectedId(item.id)}
                    />
                  );
                })}
              </div>
            )}
          </div>
        </section>

        {/* PREVIEW AND DETAILS */}
        <section className="min-w-0 rounded-xl border border-[#2e2e2e] bg-[#121212] p-4">
          <div className="mb-4 flex items-center justify-between">
            <div>
              <h2 className="text-sm font-medium text-[#fafafa]">
                Media preview
              </h2>

              <p className="mt-1 text-[10px] text-[#898989]">
                Target display: 320 × 240 pixels.
              </p>
            </div>

            <Maximize2 size={15} className="text-[#898989]" />
          </div>

          {selectedItem ? (
            <>
              <div className="overflow-hidden rounded-lg border border-[#393939] bg-[#0b0b0b] p-2">
                <MediaPreview item={selectedItem} fit={fit} />
              </div>

              <div className="mt-4">
                <div className="truncate text-xs font-medium text-[#fafafa]">
                  {selectedItem.name}
                </div>

                <div className="mt-2 flex flex-wrap gap-2">
                  <span className="rounded-full border border-[#393939] px-2.5 py-1 text-[9px] text-[#b4b4b4]">
                    {selectedItem.type.toUpperCase()}
                  </span>

                  <span className="rounded-full border border-[#393939] px-2.5 py-1 text-[9px] text-[#b4b4b4]">
                    {formatBytes(selectedItem.size)}
                  </span>

                  <span className="rounded-full border border-[#393939] px-2.5 py-1 text-[9px] text-[#b4b4b4]">
                    {selectedItem.width} × {selectedItem.height}
                  </span>
                </div>
              </div>

              {selectedItem.size > MAX_RECOMMENDED_SIZE && (
                <div className="mt-4 flex items-start gap-2 rounded-lg border border-[#66552f] bg-[#292417] p-3 text-[10px] leading-5 text-[#d6c18b]">
                  <AlertCircle size={14} className="mt-0.5 shrink-0" />
                  This file is larger than 2 MB. It may require optimization before transferring to the ESP32.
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
                  ].map((option) => (
                    <button
                      type="button"
                      key={option.id}
                      onClick={() => setFit(option.id)}
                      className={`rounded-md border px-1 py-2 text-[9px] transition ${
                        fit === option.id
                          ? "border-[#3ecf8e] bg-[#3ecf8e]/[0.07] text-[#3ecf8e]"
                          : "border-[#393939] text-[#898989] hover:text-[#fafafa]"
                      }`}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              </div>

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
                  <InfoRow
                    label="File size"
                    value={formatBytes(selectedItem.size)}
                  />
                  <InfoRow
                    label="Aspect ratio"
                    value={`${(selectedItem.width / selectedItem.height).toFixed(2)}:1`}
                  />
                  <InfoRow
                    label="Imported"
                    value={new Date(selectedItem.createdAt).toLocaleString("vi-VN")}
                  />
                </div>
              </div>

              <div className="mt-5 flex flex-col gap-2 border-t border-[#2e2e2e] pt-4">
                <button
                  type="button"
                  onClick={() => void handleSendToDevice(selectedItem)}
                  disabled={!isConnected || sending}
                  className="md-button-primary w-full justify-center text-[11px]"
                >
                  <Send size={13} />
                  {sending ? "Sending to ESP32..." : "Send to ESP32"}
                </button>

                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => handleExport(selectedItem)}
                    className="md-button-ghost flex-1 text-[10px]"
                  >
                    <Upload size={13} className="rotate-180" />
                    Export
                  </button>

                  <button
                    type="button"
                    onClick={() => handleDelete(selectedItem.id)}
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

              <div className="text-xs text-[#898989]">
                Select a media file
              </div>

              <p className="mt-1 text-[10px] text-[#666666]">
                Your selected file will appear here.
              </p>
            </div>
          )}
        </section>
      </div>

      {/* FOOTNOTE */}
      <div className="mt-5 flex items-start gap-2 rounded-lg border border-[#2e2e2e] bg-[#121212] p-4">
        <HardDrive size={14} className="mt-0.5 shrink-0 text-[#898989]" />

        <p className="text-[10px] leading-5 text-[#898989]">
          Media files are stored in this browser using IndexedDB. Select a file and click Send to ESP32 to stream a 320 × 240 RGB565 frame over USB Serial.
        </p>
      </div>
    </div>
  );
}

function InfoRow({
  label,
  value,
}: {
  label: string;
  value: string;
}) {
  return (
    <div className="flex items-start justify-between gap-3">
      <span className="text-[#898989]">{label}</span>
      <span className="max-w-[65%] break-all text-right text-[#b4b4b4]">
        {value}
      </span>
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

  useEffect(() => {
    const url = URL.createObjectURL(item.blob);
    setSrc(url);

    return () => URL.revokeObjectURL(url);
  }, [item]);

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
        {src && (
          <img
            src={src}
            alt={item.name}
            className="h-full w-full object-contain"
          />
        )}

        <div className="absolute left-2 top-2 rounded bg-[#121212]/90 px-1.5 py-1 text-[8px] text-[#b4b4b4]">
          {item.type.toUpperCase()}
        </div>

        {item.type === "gif" && (
          <div className="absolute bottom-2 right-2 rounded-full bg-[#121212]/90 p-1.5 text-[#3ecf8e]">
            <Film size={11} />
          </div>
        )}
      </div>

      <div className="min-w-0 p-2.5">
        <div className="truncate text-[10px] text-[#fafafa]">
          {item.name}
        </div>

        <div className="mt-1 text-[9px] text-[#898989]">
          {formatBytes(item.size)}
        </div>
      </div>
    </button>
  );
}