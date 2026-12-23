// src/lib/macroDeckSerial.ts

export interface DeviceInfo {
  raw: string;
  chip: string;
  model: string;
  version: string;
  panel: string;
  width: number;
  height: number;
  keyCount: number;
}

export type KeyActionName =
  | "NONE"
  | "PASTE"
  | "COPY"
  | "VOL_UP"
  | "VOL_DOWN"
  | "MUTE"
  | "SHUTDOWN"
  | "BRT_UP"
  | "BRT_DOWN";

export interface KeyConfig {
  index: number; // 0..5
  label: string;
  action: KeyActionName;
}

export interface EncoderConfig {
  cw: KeyActionName;
  ccw: KeyActionName;
  sw: KeyActionName;
}

export type ConnectionStatus = "disconnected" | "connecting" | "connected" | "error";
export type DisplayLayoutType = "dashboard" | "minimal" | "system" | "weather";

export interface WeatherDisplayFlags {
  showWeatherTemp?: boolean;
  showWeatherHumidity?: boolean;
  showWeatherForecast?: boolean;
  showWeatherClock?: boolean;
  showWeatherDate?: boolean;
  showWeatherFooter?: boolean;
}

export interface SyncClockOptions extends WeatherDisplayFlags {
  layout?: DisplayLayoutType;
  title?: string;
  subtitle?: string;
  showClock?: boolean;
  showSeconds?: boolean;
  showWifi?: boolean;
  showBattery?: boolean;
  clockFormat?: "24h" | "12h";
  dateFormat?: "DD/MM/YYYY" | "MM/DD/YYYY" | "YYYY-MM-DD";
  temperatureUnit?: "C" | "F";
}

export interface WifiAckEvent {
  type: "save" | "clear";
  ok: boolean;
  message: string;
}

export type MediaAckKind = "image" | "raw" | "anim" | "video" | "download" | "stop";

export interface MediaAckEvent {
  kind: MediaAckKind;
  ok: boolean;
  raw: string;
  message: string;
}

export interface SerialEvents {
  status: (status: ConnectionStatus, error?: string) => void;
  line: (line: string) => void;
  deviceInfo: (info: DeviceInfo) => void;
  keyDown: (keyIndex: number) => void;
  pong: (rttMs: number) => void;
  wifiAck: (result: WifiAckEvent) => void;
  mediaAck: (result: MediaAckEvent) => void;
  cfgMode: (enabled: boolean) => void;
}

interface SerialPortFilter {
  usbVendorId?: number;
  usbProductId?: number;
}
interface SerialPortRequestOptions {
  filters?: SerialPortFilter[];
}
interface SerialPortOpenOptions {
  baudRate: number;
  dataBits?: 7 | 8;
  stopBits?: 1 | 2;
  parity?: "none" | "even" | "odd";
  flowControl?: "none" | "hardware";
}
interface SerialPortLike {
  readonly readable: ReadableStream<Uint8Array> | null;
  readonly writable: WritableStream<Uint8Array> | null;
  open(options: SerialPortOpenOptions): Promise<void>;
  close(): Promise<void>;
  getInfo(): { usbVendorId?: number; usbProductId?: number };
}
interface SerialNavigatorLike {
  requestPort(options?: SerialPortRequestOptions): Promise<SerialPortLike>;
  getPorts(): Promise<SerialPortLike[]>;
}
interface LineWaiter {
  predicate?: (line: string) => boolean;
  resolve: (line: string) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const DEFAULT_WIDTH = 320;
const DEFAULT_HEIGHT = 240;
const DEFAULT_BAND_ROWS = 8;
// Khớp mức fallback SRAM thấp nhất của firmware (28 KB); tăng qua setMaxJpegBytes() khi lên 60 KB/PSRAM
export const DEFAULT_MAX_JPEG_BYTES = 28 * 1024;
const COM_PORT_STORAGE_KEY = "macrodeck_com_port";
const DISPLAY_CONFIG_STORAGE_KEY = "macro-deck-display-config-v1";

export function normalizeComPort(port?: string | null): string | null {
  if (typeof port !== "string") return null;
  const cleaned = port.trim().toUpperCase();
  return cleaned.length > 0 ? cleaned : null;
}

export function getSavedComPort(): string | null {
  if (typeof localStorage === "undefined") return null;
  try {
    return normalizeComPort(localStorage.getItem(COM_PORT_STORAGE_KEY));
  } catch {
    return null;
  }
}

export function setSavedComPort(port?: string | null): string | null {
  const normalized = normalizeComPort(port);
  if (typeof localStorage !== "undefined") {
    try {
      if (normalized) localStorage.setItem(COM_PORT_STORAGE_KEY, normalized);
      else localStorage.removeItem(COM_PORT_STORAGE_KEY);
    } catch {
      // ignore storage errors
    }
  }
  return normalized;
}

function loadSavedDisplayClockOptions(): SyncClockOptions {
  if (typeof localStorage === "undefined") return {};
  try {
    const raw = localStorage.getItem(DISPLAY_CONFIG_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Partial<SyncClockOptions>;
    return {
      layout: parsed.layout,
      title: parsed.title,
      subtitle: parsed.subtitle,
      showClock: parsed.showClock,
      showSeconds: parsed.showSeconds,
      showWifi: parsed.showWifi,
      showBattery: parsed.showBattery,
      clockFormat: parsed.clockFormat,
      dateFormat: parsed.dateFormat,
      temperatureUnit: parsed.temperatureUnit === "F" ? "F" : "C",
      showWeatherTemp: parsed.showWeatherTemp,
      showWeatherHumidity: parsed.showWeatherHumidity,
      showWeatherForecast: parsed.showWeatherForecast,
      showWeatherClock: parsed.showWeatherClock,
      showWeatherDate: parsed.showWeatherDate,
      showWeatherFooter: parsed.showWeatherFooter,
    };
  } catch {
    return {};
  }
}

function normalizeSdPath(sdPath: string): string {
  const trimmed = sdPath.replace(/[\r\n|]/g, "").trim().replace(/\\/g, "/");
  if (!trimmed) throw new Error("Đường dẫn thẻ SD không hợp lệ.");
  const withSlash = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  const parts = withSlash.split("/").filter(Boolean);
  if (parts.length === 0) throw new Error("Đường dẫn thẻ SD thiếu tên file.");
  if (parts.some((p) => p === "." || p === ".." || p.startsWith("._"))) {
    throw new Error("Đường dẫn SD không được chứa '..', '.' hoặc file '._*'.");
  }
  return `/${parts.join("/")}`;
}

export class MacroDeckSerialClient {
  private port: SerialPortLike | null = null;
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private writer: WritableStreamDefaultWriter<Uint8Array> | null = null;
  private readLoopPromise: Promise<void> | null = null;

  private textDecoder = new TextDecoder();
  private textEncoder = new TextEncoder();
  private lineBuffer = "";

  private status: ConnectionStatus = "disconnected";
  private isDisconnecting = false;
  private deviceInfo: DeviceInfo | null = null;
  private lastPingSentAt = 0;
  private maxJpegBytes = DEFAULT_MAX_JPEG_BYTES;

  private keepaliveTimer: ReturnType<typeof setInterval> | null = null;
  private keepalivePaused = false;
  private autoReplyReqTime = true;

  private writeQueue: Promise<void> = Promise.resolve();
  private inExclusiveWrite = false;
  private lineWaiters: LineWaiter[] = [];
  private frameAckResolver: ((result: { ok: boolean; msg: string }) => void) | null = null;
  private jpegAckResolver: ((result: { ok: boolean; msg: string }) => void) | null = null;
  private jpegCanvas: HTMLCanvasElement | null = null;
  private jpegCanvasContext: CanvasRenderingContext2D | null = null;
  private mediaAckResolver: ((result: MediaAckEvent) => void) | null = null;

  private listeners: { [K in keyof SerialEvents]: Set<SerialEvents[K]> } = {
    status: new Set(),
    line: new Set(),
    deviceInfo: new Set(),
    keyDown: new Set(),
    pong: new Set(),
    wifiAck: new Set(),
    mediaAck: new Set(),
    cfgMode: new Set(),
  };

  private handleDisconnectEvent = () => {
    void this.disconnect("Thiết bị đã bị rút cáp.");
  };

  private handlePageHide = () => {
    if (this.status === "connected" && this.writer) {
      void this.writeRawDirect(this.textEncoder.encode("CFG_MODE|0\n")).catch(() => {});
    }
  };

  public isSupported(): boolean {
    return typeof navigator !== "undefined" && "serial" in navigator;
  }
  public getStatus(): ConnectionStatus {
    return this.status;
  }
  public getDeviceInfo(): DeviceInfo | null {
    return this.deviceInfo;
  }
  public getMaxJpegBytes(): number {
    return this.maxJpegBytes;
  }
  public setMaxJpegBytes(bytes: number): void {
    this.maxJpegBytes = Math.max(8 * 1024, Math.min(128 * 1024, Math.round(bytes)));
  }
  public setAutoReplyReqTime(enabled: boolean): void {
    this.autoReplyReqTime = enabled;
  }
  public setKeepalivePaused(paused: boolean): void {
    this.keepalivePaused = paused;
  }

  public on<K extends keyof SerialEvents>(event: K, handler: SerialEvents[K]): () => void {
    this.listeners[event].add(handler);
    return () => {
      this.listeners[event].delete(handler);
    };
  }

  private emit<K extends keyof SerialEvents>(
    event: K,
    ...args: Parameters<SerialEvents[K]>
  ): void {
    this.listeners[event].forEach((handler) => {
      (handler as (...a: Parameters<SerialEvents[K]>) => void)(...args);
    });
  }

  private setStatus(next: ConnectionStatus, error?: string): void {
    this.status = next;
    this.emit("status", next, error);
  }

  private rejectAllLineWaiters(reason: string): void {
    const waiters = this.lineWaiters.splice(0, this.lineWaiters.length);
    for (const waiter of waiters) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error(reason));
    }
  }

  private dispatchLineWaiter(line: string): boolean {
    const idx = this.lineWaiters.findIndex((w) => (w.predicate ? w.predicate(line) : true));
    if (idx < 0) return false;
    const [waiter] = this.lineWaiters.splice(idx, 1);
    clearTimeout(waiter.timer);
    waiter.resolve(line);
    return true;
  }

  public waitForLine(
    timeoutMs = 10000,
    predicate?: (line: string) => boolean
  ): Promise<string> {
    if (this.status !== "connected") {
      return Promise.reject(new Error("ESP32-S3 chưa được kết nối."));
    }
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.lineWaiters.findIndex((w) => w.resolve === resolve);
        if (idx >= 0) this.lineWaiters.splice(idx, 1);
        reject(new Error(`Hết thời gian chờ Serial (${timeoutMs}ms).`));
      }, timeoutMs);
      this.lineWaiters.push({ predicate, resolve, reject, timer });
    });
  }

  public async runExclusiveSerial<T>(fn: () => Promise<T>): Promise<T> {
    const prevPaused = this.keepalivePaused;
    this.keepalivePaused = true;
    try {
      return await this.enqueueWrite(async () => {
        const prevInExclusive = this.inExclusiveWrite;
        this.inExclusiveWrite = true;
        try {
          return await fn();
        } finally {
          this.inExclusiveWrite = prevInExclusive;
        }
      });
    } finally {
      this.keepalivePaused = prevPaused;
    }
  }

  private startKeepalive(intervalMs = 15000): void {
    this.stopKeepalive();
    this.keepaliveTimer = setInterval(() => {
      if (this.status === "connected" && !this.keepalivePaused) {
        void this.ping().catch(() => {});
      }
    }, intervalMs);
  }

  private stopKeepalive(): void {
    if (this.keepaliveTimer !== null) {
      clearInterval(this.keepaliveTimer);
      this.keepaliveTimer = null;
    }
  }

  public async connect(
    baudRate = 2000000,
    options?: SerialPortRequestOptions
  ): Promise<void> {
    if (!this.isSupported()) {
      const msg =
        "Trình duyệt không hỗ trợ Web Serial API. Hãy dùng Chrome hoặc Edge trên HTTPS/localhost.";
      this.setStatus("error", msg);
      throw new Error(msg);
    }
    if (this.status === "connected" || this.status === "connecting") return;

    this.setStatus("connecting");
    try {
      const serial = (navigator as unknown as { serial: SerialNavigatorLike }).serial;
      const port = await serial.requestPort(options);
      await port.open({
        baudRate,
        dataBits: 8,
        stopBits: 1,
        parity: "none",
        flowControl: "none",
      });

      this.port = port;
      this.writer = port.writable?.getWriter() ?? null;
      this.reader = port.readable?.getReader() ?? null;
      if (!this.writer || !this.reader) {
        throw new Error("Không thể mở luồng đọc/ghi Serial.");
      }

      if (typeof navigator !== "undefined" && "serial" in navigator) {
        (navigator.serial as unknown as EventTarget).addEventListener(
          "disconnect",
          this.handleDisconnectEvent
        );
      }
      if (typeof window !== "undefined") {
        window.addEventListener("pagehide", this.handlePageHide);
      }

      this.setStatus("connected");
      this.readLoopPromise = this.readLoop();
      this.startKeepalive(15000);

      await this.handshake();
      await this.setConfigMode(true);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Kết nối Serial thất bại.";
      this.stopKeepalive();
      await this.cleanupStreams(false, false);
      this.setStatus("error", msg);
      throw err;
    }
  }

  public async disconnect(reason?: string): Promise<void> {
    if (this.isDisconnecting) return;
    this.isDisconnecting = true;
    this.stopKeepalive();
    try {
      await this.cleanupStreams(true, true);
      this.deviceInfo = null;
      this.setStatus("disconnected", reason);
    } finally {
      this.isDisconnecting = false;
    }
  }

  private async cleanupStreams(waitReadLoop: boolean, sendUnlock: boolean): Promise<void> {
    if (typeof navigator !== "undefined" && "serial" in navigator) {
      (navigator.serial as unknown as EventTarget).removeEventListener(
        "disconnect",
        this.handleDisconnectEvent
      );
    }
    if (typeof window !== "undefined") {
      window.removeEventListener("pagehide", this.handlePageHide);
    }

    if (sendUnlock && this.writer) {
      try {
        await this.writer.write(this.textEncoder.encode("CFG_MODE|0\n"));
      } catch {
        // ignore if already unplugged
      }
    }

    this.rejectAllLineWaiters("Mất kết nối Serial.");

    if (this.frameAckResolver) {
      const resolve = this.frameAckResolver;
      this.frameAckResolver = null;
      resolve({ ok: false, msg: "DISCONNECTED" });
    }
    if (this.jpegAckResolver) {
      const resolve = this.jpegAckResolver;
      this.jpegAckResolver = null;
      resolve({ ok: false, msg: "DISCONNECTED" });
    }
    if (this.mediaAckResolver) {
      const resolve = this.mediaAckResolver;
      this.mediaAckResolver = null;
      resolve({
        kind: "stop",
        ok: false,
        raw: "DISCONNECTED",
        message: "Mất kết nối Serial khi chờ phản hồi media.",
      });
    }

    const reader = this.reader;
    this.reader = null;
    if (reader) {
      await reader.cancel().catch(() => {});
      try {
        reader.releaseLock();
      } catch {
        // ignore
      }
    }
    if (waitReadLoop && this.readLoopPromise) {
      await this.readLoopPromise.catch(() => {});
    }
    this.readLoopPromise = null;

    const writer = this.writer;
    this.writer = null;
    if (writer) {
      await writer.close().catch(() => {});
      try {
        writer.releaseLock();
      } catch {
        // ignore
      }
    }

    const port = this.port;
    this.port = null;
    if (port) {
      await port.close().catch(() => {});
    }

    this.lineBuffer = "";
    this.writeQueue = Promise.resolve();
    this.inExclusiveWrite = false;
    this.keepalivePaused = false;
  }

  private async readLoop(): Promise<void> {
    const reader = this.reader;
    if (!reader) return;
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (!value || value.length === 0) continue;

        this.lineBuffer += this.textDecoder.decode(value, { stream: true });
        const lines = this.lineBuffer.split(/\r?\n/);
        this.lineBuffer = lines.pop() ?? "";

        for (const raw of lines) {
          const line = raw.trim();
          if (line.length > 0) this.handleLine(line);
        }
      }
    } catch {
      if (this.status === "connected" && !this.isDisconnecting) {
        void this.disconnect("Mất kết nối Serial.");
      }
    }
  }

  private resolveMediaAck(ev: MediaAckEvent): void {
    this.emit("mediaAck", ev);
    if (this.mediaAckResolver) {
      const resolve = this.mediaAckResolver;
      this.mediaAckResolver = null;
      resolve(ev);
    }
  }

  private handleLine(line: string): void {
    this.emit("line", line);
    this.dispatchLineWaiter(line);

    if (line === "CFG_MODE_ON") {
      this.emit("cfgMode", true);
      return;
    }
    if (line === "CFG_MODE_OFF") {
      this.emit("cfgMode", false);
      return;
    }
    if (line === "REQ_TIME") {
      if (this.autoReplyReqTime && this.status === "connected" && !this.keepalivePaused) {
        void this.syncClock(new Date(), loadSavedDisplayClockOptions()).catch(() => {});
      }
      return;
    }
    if (line === "WIFI_OK") {
      this.emit("wifiAck", {
        type: "save",
        ok: true,
        message: "Đã lưu Wi-Fi vào NVS và đang kết nối NTP/Weather.",
      });
      return;
    }
    if (line === "CLEAR_WIFI_OK") {
      this.emit("wifiAck", {
        type: "clear",
        ok: true,
        message: "Đã xóa cấu hình Wi-Fi trên ESP32-S3.",
      });
      return;
    }
    if (line === "ERROR:INVALID_WIFI") {
      this.emit("wifiAck", {
        type: "save",
        ok: false,
        message: "SSID/mật khẩu Wi-Fi không hợp lệ.",
      });
      return;
    }

    if (line === "MEDIA_IMG_OK") {
      this.resolveMediaAck({
        kind: "image",
        ok: true,
        raw: line,
        message: "Đã hiển thị ảnh JPEG từ thẻ SD.",
      });
      return;
    }
    if (line === "MEDIA_RAW_OK") {
      this.resolveMediaAck({
        kind: "raw",
        ok: true,
        raw: line,
        message: "Đã hiển thị ảnh .565 RGB565 từ thẻ SD.",
      });
      return;
    }
    if (line === "MEDIA_ANIM_OK") {
      this.resolveMediaAck({
        kind: "anim",
        ok: true,
        raw: line,
        message: "Đang phát video .anim565 từ thẻ SD.",
      });
      return;
    }
    if (line === "MEDIA_PLAY_OK") {
      this.resolveMediaAck({
        kind: "video",
        ok: true,
        raw: line,
        message: "Đang phát video MJPEG từ thẻ SD.",
      });
      return;
    }
    if (line === "MEDIA_DL_OK") {
      this.resolveMediaAck({
        kind: "download",
        ok: true,
        raw: line,
        message: "Đã tải media về thẻ SD thành công.",
      });
      return;
    }
    if (line === "MEDIA_STOP_OK") {
      this.resolveMediaAck({
        kind: "stop",
        ok: true,
        raw: line,
        message: "Đã dừng media và quay về Dashboard.",
      });
      return;
    }

    if (line.startsWith("ERROR:MEDIA_")) {
      const kind: MediaAckKind = line.startsWith("ERROR:MEDIA_IMG")
        ? "image"
        : line.startsWith("ERROR:MEDIA_RAW")
          ? "raw"
          : line.startsWith("ERROR:MEDIA_ANIM")
            ? "anim"
            : line.startsWith("ERROR:MEDIA_PLAY")
              ? "video"
              : "download";
      this.resolveMediaAck({
        kind,
        ok: false,
        raw: line,
        message: `Lỗi media trên ESP32-S3: ${line}`,
      });
      return;
    }

    if (line.startsWith("DEVICE|")) {
      const parts = line.split("|");
      const info: DeviceInfo = {
        raw: line,
        chip: parts[1] ?? "ESP32S3",
        model: parts[2] ?? "UNKNOWN",
        version: parts[3] ?? "0.0.0",
        panel: parts[4] ?? "ST7789",
        width: Number(parts[5]) || DEFAULT_WIDTH,
        height: Number(parts[6]) || DEFAULT_HEIGHT,
        keyCount: Number(parts[7]) || 6,
      };
      this.deviceInfo = info;
      this.emit("deviceInfo", info);
      return;
    }

    if (line === "PONG") {
      const rtt = this.lastPingSentAt > 0 ? performance.now() - this.lastPingSentAt : 0;
      this.emit("pong", Math.round(rtt));
      return;
    }
    if (line.startsWith("KEY_DOWN|")) {
      const idx = Number(line.split("|")[1]);
      if (!Number.isNaN(idx)) this.emit("keyDown", idx);
      return;
    }
    if (line.startsWith("KEY|")) {
      const parts = line.split("|");
      const idx = Number(parts[1]);
      if (!Number.isNaN(idx) && parts[2]?.trim() === "DOWN") this.emit("keyDown", idx);
      return;
    }

    if (line === "JPG_OK" || line.startsWith("ERROR:JPG_")) {
      if (this.jpegAckResolver) {
        const resolve = this.jpegAckResolver;
        this.jpegAckResolver = null;
        resolve({ ok: line === "JPG_OK", msg: line });
      }
      return;
    }
    if (line === "FRAME_OK" || line.startsWith("ERROR:")) {
      if (this.frameAckResolver) {
        const resolve = this.frameAckResolver;
        this.frameAckResolver = null;
        resolve({ ok: line === "FRAME_OK", msg: line });
      }
    }
  }

  private enqueueWrite<T>(task: () => Promise<T>): Promise<T> {
    if (this.inExclusiveWrite) return task();
    const run = this.writeQueue.then(task, task);
    this.writeQueue = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  private async writeRawDirect(data: Uint8Array): Promise<void> {
    if (!this.writer || this.status !== "connected") {
      throw new Error("ESP32-S3 chưa được kết nối.");
    }
    await this.writer.write(data);
  }

  public writeRaw(data: Uint8Array | string): Promise<void> {
    const bytes = typeof data === "string" ? this.textEncoder.encode(data) : data;
    return this.enqueueWrite(() => this.writeRawDirect(bytes));
  }

  public sendLine(command: string): Promise<void> {
    const clean = command.replace(/[\r\n]/g, "");
    return this.enqueueWrite(() => this.writeRawDirect(this.textEncoder.encode(`${clean}\n`)));
  }

  public async sendCommand(command: string): Promise<void> {
    await this.sendLine(command);
  }

  private sendMediaCommandWithAck(
    kind: MediaAckKind,
    command: string,
    timeoutMs = 10000
  ): Promise<MediaAckEvent> {
    const clean = command.replace(/[\r\n]/g, "");
    return this.enqueueWrite(async () => {
      if (!this.writer || this.status !== "connected") {
        throw new Error("ESP32-S3 chưa được kết nối.");
      }
      const ackPromise = new Promise<MediaAckEvent>((resolve) => {
        const timer = setTimeout(() => {
          this.mediaAckResolver = null;
          resolve({
            kind,
            ok: false,
            raw: "ERROR:MEDIA_TIMEOUT",
            message: "Hết thời gian chờ ESP32-S3 phản hồi media.",
          });
        }, timeoutMs);
        this.mediaAckResolver = (ev) => {
          clearTimeout(timer);
          resolve(ev);
        };
      });
      await this.writeRawDirect(this.textEncoder.encode(`${clean}\n`));
      const ack = await ackPromise;
      if (!ack.ok) throw new Error(ack.message);
      return ack;
    });
  }

  public async playMediaImage(sdPath: string, timeoutMs = 8000): Promise<MediaAckEvent> {
    return this.sendMediaCommandWithAck("image", `MEDIA_IMG|${normalizeSdPath(sdPath)}`, timeoutMs);
  }

  public async playMediaRaw(sdPath: string, timeoutMs = 8000): Promise<MediaAckEvent> {
    return this.sendMediaCommandWithAck("raw", `MEDIA_RAW|${normalizeSdPath(sdPath)}`, timeoutMs);
  }

  public async playMediaAnim(
    sdPath: string,
    fps = 0,
    timeoutMs = 8000
  ): Promise<MediaAckEvent> {
    const path = normalizeSdPath(sdPath);
    const clampedFps = fps <= 0 ? 0 : Math.min(60, Math.round(fps));
    const cmd = clampedFps > 0 ? `MEDIA_ANIM|${path}|${clampedFps}` : `MEDIA_ANIM|${path}`;
    return this.sendMediaCommandWithAck("anim", cmd, timeoutMs);
  }

  // fps = 0 -> free-run chạy hết tốc lực kiểu CYD
  public async playMediaVideo(
    sdPath: string,
    fps = 0,
    timeoutMs = 8000
  ): Promise<MediaAckEvent> {
    const path = normalizeSdPath(sdPath);
    const clampedFps = fps <= 0 ? 0 : Math.min(60, Math.round(fps));
    return this.sendMediaCommandWithAck("video", `MEDIA_PLAY|${path}|${clampedFps}`, timeoutMs);
  }

  public async downloadMediaToSd(
    url: string,
    sdPath: string,
    timeoutMs = 30000
  ): Promise<MediaAckEvent> {
    const cleanUrl = url.replace(/[\r\n|]/g, "").trim();
    if (!/^https?:\/\//i.test(cleanUrl)) {
      throw new Error("URL media phải bắt đầu bằng http:// hoặc https://.");
    }
    return this.sendMediaCommandWithAck(
      "download",
      `MEDIA_DL|${cleanUrl}|${normalizeSdPath(sdPath)}`,
      timeoutMs
    );
  }

  public async stopMedia(timeoutMs = 5000): Promise<MediaAckEvent> {
    return this.sendMediaCommandWithAck("stop", "MEDIA_STOP", timeoutMs);
  }

  public async switchToClockDashboard(): Promise<void> {
    await this.stopMedia();
  }
  public async switchToWeatherDashboard(): Promise<void> {
    await this.setDisplayConfig({ layout: "weather" });
    await this.stopMedia();
  }
  public async handshake(): Promise<void> {
    await this.sendLine("HELLO");
  }
  public async setConfigMode(enabled: boolean): Promise<void> {
    await this.sendLine(`CFG_MODE|${enabled ? 1 : 0}`);
  }
  public async ping(): Promise<void> {
    this.lastPingSentAt = performance.now();
    await this.sendLine("PING");
  }
  public async setDashboardMode(): Promise<void> {
    await this.sendLine("DASH");
  }
  public async setMediaMode(): Promise<void> {
    await this.sendLine("MEDIA");
  }
  public async setBrightness(value0To255: number): Promise<void> {
    const clamped = Math.max(15, Math.min(255, Math.round(value0To255)));
    await this.sendLine(`BRIGHT|${clamped}`);
  }
  public async setWeatherCoords(lat: number, lon: number): Promise<void> {
    await this.sendLine(`SET_WEATHER|${lat.toFixed(4)}|${lon.toFixed(4)}`);
  }
  public async setTitleConfig(title: string, footer: string): Promise<void> {
    const safeTitle = title.replace(/[|\r\n]/g, " ").trim() || "MACRO DECK";
    const safeFooter = footer.replace(/[|\r\n]/g, " ").trim() || "CONTROL CENTER";
    await this.sendLine(`TITLE|${safeTitle}|${safeFooter}`);
  }
  public async setWeatherConfig(flags: WeatherDisplayFlags): Promise<void> {
    const b = (v: boolean | undefined, fallback = true) => ((v ?? fallback) ? 1 : 0);
    await this.sendLine(
      `WCFG|${b(flags.showWeatherTemp)}|${b(flags.showWeatherHumidity)}|${b(
        flags.showWeatherForecast
      )}|${b(flags.showWeatherClock)}|${b(flags.showWeatherDate)}|${b(flags.showWeatherFooter)}`
    );
  }
  public async setWifiConfig(ssid: string, password: string): Promise<void> {
    const cleanSsid = ssid.replace(/[\r\n|]/g, "").trim();
    const cleanPass = password.replace(/[\r\n|]/g, "");
    if (!cleanSsid) throw new Error("Vui lòng nhập tên Wi-Fi (SSID).");
    await this.sendLine(`WIFI|${cleanSsid}|${cleanPass}`);
  }
  public async clearWifiConfig(): Promise<void> {
    await this.sendLine("CLEAR_WIFI");
  }

  public async setDisplayConfig(options?: SyncClockOptions): Promise<void> {
    const saved = loadSavedDisplayClockOptions();
    const layout = options?.layout ?? saved.layout ?? "dashboard";
    const clockFormat = options?.clockFormat ?? saved.clockFormat ?? "24h";
    const dateFormat = options?.dateFormat ?? saved.dateFormat ?? "DD/MM/YYYY";
    const showClock = options?.showClock ?? saved.showClock ?? true;
    const showSeconds = options?.showSeconds ?? saved.showSeconds ?? false;
    const showWifi = options?.showWifi ?? saved.showWifi ?? true;
    const showBattery = options?.showBattery ?? saved.showBattery ?? true;
    const temperatureUnit = options?.temperatureUnit ?? saved.temperatureUnit ?? "C";
    await this.sendLine(
      `CFG|${layout}|${clockFormat}|${dateFormat}|${showClock ? 1 : 0}|${
        showSeconds ? 1 : 0
      }|${showWifi ? 1 : 0}|${showBattery ? 1 : 0}|${temperatureUnit}`
    );
  }

  public async syncClock(now = new Date(), options?: SyncClockOptions): Promise<void> {
    const pad = (n: number) => String(n).padStart(2, "0");
    const saved = loadSavedDisplayClockOptions();
    const layout = options?.layout ?? saved.layout ?? "dashboard";
    const showClock = options?.showClock ?? saved.showClock ?? true;
    const showSeconds = options?.showSeconds ?? saved.showSeconds ?? false;
    const showWifi = options?.showWifi ?? saved.showWifi ?? true;
    const showBattery = options?.showBattery ?? saved.showBattery ?? true;
    const clockFormat = options?.clockFormat ?? saved.clockFormat ?? "24h";
    const dateFormat = options?.dateFormat ?? saved.dateFormat ?? "DD/MM/YYYY";

    let timeStr = `${pad(now.getHours())}:${pad(now.getMinutes())}${
      showSeconds ? `:${pad(now.getSeconds())}` : ""
    }`;
    if (clockFormat === "12h") {
      const h24 = now.getHours();
      const period = h24 >= 12 ? "PM" : "AM";
      const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
      timeStr = `${pad(h12)}:${pad(now.getMinutes())}${
        showSeconds ? `:${pad(now.getSeconds())}` : ""
      } ${period}`;
    }

    const day = pad(now.getDate());
    const month = pad(now.getMonth() + 1);
    const year = now.getFullYear();
    const dateStr =
      dateFormat === "MM/DD/YYYY"
        ? `${month}/${day}/${year}`
        : dateFormat === "YYYY-MM-DD"
          ? `${year}-${month}-${day}`
          : `${day}/${month}/${year}`;
    const weekdays = ["SUNDAY", "MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY"];

    await this.sendLine(
      `TIME|${timeStr.replace(/[\r\n|]/g, " ")}|${dateStr.replace(/[\r\n|]/g, " ")}|${
        weekdays[now.getDay()]
      }|${layout}|${showClock ? 1 : 0}|${showSeconds ? 1 : 0}|${showWifi ? 1 : 0}|${
        showBattery ? 1 : 0
      }`
    );
  }

  public async setKeyConfig(config: KeyConfig): Promise<void> {
    await this.sendLine(`SET_KEY|${config.index}|${config.action.replace(/[\r\n|]/g, " ").trim()}`);
  }
  public async setEncoderConfig(config: EncoderConfig): Promise<void> {
    await this.sendLine(`SET_ENC|${config.cw}|${config.ccw}|${config.sw}`);
  }

  public rgbaToRgb565LittleEndian(
    rgba: Uint8ClampedArray,
    width = DEFAULT_WIDTH,
    height = DEFAULT_HEIGHT
  ): Uint8Array {
    const out = new Uint8Array(width * height * 2);
    let ptr = 0;
    for (let i = 0; i < rgba.length; i += 4) {
      const r5 = (rgba[i] >> 3) & 0x1f;
      const g6 = (rgba[i + 1] >> 2) & 0x3f;
      const b5 = (rgba[i + 2] >> 3) & 0x1f;
      const rgb565 = (r5 << 11) | (g6 << 5) | b5;
      out[ptr++] = rgb565 & 0xff;
      out[ptr++] = (rgb565 >> 8) & 0xff;
    }
    return out;
  }

  public sendRgb565Buffer(
    rgb565Bytes: Uint8Array,
    width = DEFAULT_WIDTH,
    height = DEFAULT_HEIGHT,
    bandRows = DEFAULT_BAND_ROWS,
    timeoutMs = 15000
  ): Promise<void> {
    const expectedSize = width * height * 2;
    if (rgb565Bytes.byteLength !== expectedSize) {
      return Promise.reject(
        new Error(`Kích thước frame không hợp lệ: ${rgb565Bytes.byteLength} (cần ${expectedSize}).`)
      );
    }
    return this.enqueueWrite(async () => {
      if (!this.writer || this.status !== "connected") {
        throw new Error("ESP32-S3 chưa được kết nối.");
      }
      const ackPromise = new Promise<{ ok: boolean; msg: string }>((resolve) => {
        const timer = setTimeout(() => {
          this.frameAckResolver = null;
          resolve({ ok: false, msg: "ERROR:FRAME_TIMEOUT" });
        }, timeoutMs);
        this.frameAckResolver = (result) => {
          clearTimeout(timer);
          resolve(result);
        };
      });

      await this.writeRawDirect(this.textEncoder.encode(`FRAME|${expectedSize}\n`));
      const rowBytes = width * 2;
      for (let y = 0; y < height; y += bandRows) {
        const rows = Math.min(bandRows, height - y);
        await this.writeRawDirect(rgb565Bytes.subarray(y * rowBytes, (y + rows) * rowBytes));
      }
      const ack = await ackPromise;
      if (!ack.ok) throw new Error(`Gửi frame thất bại: ${ack.msg}`);
    });
  }

  public sendJpegBuffer(jpegBytes: Uint8Array, timeoutMs = 6000): Promise<void> {
    const maxBytes = this.maxJpegBytes;
    if (jpegBytes.byteLength === 0 || jpegBytes.byteLength > maxBytes) {
      return Promise.reject(
        new Error(`JPEG frame vượt giới hạn: ${jpegBytes.byteLength} B (tối đa ${maxBytes} B).`)
      );
    }
    const payload = jpegBytes;
    return this.enqueueWrite(async () => {
      if (!this.writer || this.status !== "connected") {
        throw new Error("ESP32-S3 chưa được kết nối.");
      }
      if (this.jpegAckResolver) {
        throw new Error("Đang có một JPEG frame khác chờ ESP32-S3 xác nhận.");
      }
      const ackPromise = new Promise<{ ok: boolean; msg: string }>((resolve) => {
        const timer = setTimeout(() => {
          if (this.jpegAckResolver) this.jpegAckResolver = null;
          resolve({ ok: false, msg: "ERROR:JPG_TIMEOUT" });
        }, timeoutMs);
        this.jpegAckResolver = (result) => {
          clearTimeout(timer);
          resolve(result);
        };
      });
      try {
        await this.writeRawDirect(this.textEncoder.encode(`JPG|${payload.byteLength}\n`));
        const chunkSize = 16384;
        for (let offset = 0; offset < payload.byteLength; offset += chunkSize) {
          await this.writeRawDirect(
            payload.subarray(offset, Math.min(offset + chunkSize, payload.byteLength))
          );
        }
        const ack = await ackPromise;
        if (!ack.ok) throw new Error(`Gửi JPEG thất bại: ${ack.msg}`);
      } catch (error) {
        this.jpegAckResolver = null;
        throw error;
      }
    });
  }

  private getJpegCanvas(width: number, height: number): {
    canvas: HTMLCanvasElement;
    context: CanvasRenderingContext2D;
  } {
    if (!this.jpegCanvas) {
      this.jpegCanvas = document.createElement("canvas");
      this.jpegCanvasContext = this.jpegCanvas.getContext("2d", {
        alpha: false,
        desynchronized: true,
      });
    }
    if (!this.jpegCanvasContext) {
      throw new Error("Không thể khởi tạo JPEG canvas context.");
    }
    if (this.jpegCanvas.width !== width || this.jpegCanvas.height !== height) {
      this.jpegCanvas.width = width;
      this.jpegCanvas.height = height;
    }
    return { canvas: this.jpegCanvas, context: this.jpegCanvasContext };
  }

  private async canvasToJpegWithinMaxBytes(
    canvas: HTMLCanvasElement,
    preferredQuality: number
  ): Promise<Uint8Array> {
    const startQ = Math.max(0.12, Math.min(0.90, preferredQuality));
    const qualities: number[] = [];
    for (let q = startQ; q >= 0.14; q -= 0.08) qualities.push(Number(q.toFixed(2)));
    if (qualities[qualities.length - 1] > 0.10) qualities.push(0.10);

    let lastSize = 0;
    for (const q of qualities) {
      const blob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(
          (b) => (b ? resolve(b) : reject(new Error("Trình duyệt không mã hóa được JPEG."))),
          "image/jpeg",
          q
        );
      });
      lastSize = blob.size;
      if (blob.size <= this.maxJpegBytes) {
        return new Uint8Array(await blob.arrayBuffer());
      }
    }
    throw new Error(
      `JPEG frame quá lớn (${Math.ceil(lastSize / 1024)} KB, giới hạn ${Math.round(
        this.maxJpegBytes / 1024
      )} KB).`
    );
  }

  public async sendCanvasJpegFrame(
    canvas: HTMLCanvasElement,
    quality = 0.55,
    timeoutMs = 6000
  ): Promise<void> {
    const width = DEFAULT_WIDTH;
    const height = DEFAULT_HEIGHT;
    const { canvas: target, context: ctx } = this.getJpegCanvas(width, height);
    ctx.fillStyle = "#000000";
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(canvas, 0, 0, width, height);
    const bytes = await this.canvasToJpegWithinMaxBytes(target, quality);
    await this.sendJpegBuffer(bytes, timeoutMs);
  }

  public async sendMediaJpegFrame(
    source: HTMLImageElement | HTMLVideoElement | HTMLCanvasElement,
    quality = 0.65,
    timeoutMs = 15000
  ): Promise<void> {
    const width = DEFAULT_WIDTH;
    const height = DEFAULT_HEIGHT;
    const { canvas, context: ctx } = this.getJpegCanvas(width, height);
    ctx.fillStyle = "#000000";
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(source, 0, 0, width, height);
    const bytes = await this.canvasToJpegWithinMaxBytes(canvas, quality);
    await this.sendJpegBuffer(bytes, timeoutMs);
  }

  public async sendCanvasFrame(
    canvas: HTMLCanvasElement,
    bandRows = DEFAULT_BAND_ROWS
  ): Promise<void> {
    const width = DEFAULT_WIDTH;
    const height = DEFAULT_HEIGHT;
    const target = document.createElement("canvas");
    target.width = width;
    target.height = height;
    const ctx = target.getContext("2d");
    if (!ctx) throw new Error("Không thể khởi tạo 2D canvas context.");
    ctx.fillStyle = "#000000";
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(canvas, 0, 0, width, height);
    const rgba = ctx.getImageData(0, 0, width, height).data;
    await this.sendRgb565Buffer(this.rgbaToRgb565LittleEndian(rgba, width, height), width, height, bandRows);
  }

  public async sendMediaFrame(
    source: HTMLImageElement | HTMLVideoElement,
    bandRows = DEFAULT_BAND_ROWS
  ): Promise<void> {
    const width = DEFAULT_WIDTH;
    const height = DEFAULT_HEIGHT;
    const target = document.createElement("canvas");
    target.width = width;
    target.height = height;
    const ctx = target.getContext("2d");
    if (!ctx) throw new Error("Không thể khởi tạo 2D canvas context.");
    ctx.fillStyle = "#000000";
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(source, 0, 0, width, height);
    const rgba = ctx.getImageData(0, 0, width, height).data;
    await this.sendRgb565Buffer(this.rgbaToRgb565LittleEndian(rgba, width, height), width, height, bandRows);
  }
}

export const macroDeckSerial = new MacroDeckSerialClient();