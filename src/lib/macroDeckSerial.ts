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

export type ConnectionStatus =
  | "disconnected"
  | "connecting"
  | "connected"
  | "error";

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

export interface SerialEvents {
  status: (status: ConnectionStatus, error?: string) => void;
  line: (line: string) => void;
  deviceInfo: (info: DeviceInfo) => void;
  keyDown: (keyIndex: number) => void;
  pong: (rttMs: number) => void;
  wifiAck: (result: WifiAckEvent) => void;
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

const DEFAULT_WIDTH = 320;
const DEFAULT_HEIGHT = 240;
const DEFAULT_BAND_ROWS = 8;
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
      if (normalized) {
        localStorage.setItem(COM_PORT_STORAGE_KEY, normalized);
      } else {
        localStorage.removeItem(COM_PORT_STORAGE_KEY);
      }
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

  private keepaliveTimer: ReturnType<typeof setInterval> | null = null;
  private autoReplyReqTime = true;

  private writeQueue: Promise<void> = Promise.resolve();
  private frameAckResolver: ((result: { ok: boolean; msg: string }) => void) | null =
    null;

  private listeners: {
    [K in keyof SerialEvents]: Set<SerialEvents[K]>;
  } = {
    status: new Set(),
    line: new Set(),
    deviceInfo: new Set(),
    keyDown: new Set(),
    pong: new Set(),
    wifiAck: new Set(),
    cfgMode: new Set(),
  };

  private handleDisconnectEvent = () => {
    void this.disconnect("Thiết bị đã bị rút cáp.");
  };

  private handlePageHide = () => {
    if (this.status === "connected" && this.writer) {
      void this.writeRaw(this.textEncoder.encode("CFG_MODE|0\n")).catch(() => {});
    }
  };

  public isSupported(): boolean {
    if (typeof navigator === "undefined") return false;
    return "serial" in navigator;
  }

  public getStatus(): ConnectionStatus {
    return this.status;
  }

  public getDeviceInfo(): DeviceInfo | null {
    return this.deviceInfo;
  }

  public setAutoReplyReqTime(enabled: boolean): void {
    this.autoReplyReqTime = enabled;
  }

  public on<K extends keyof SerialEvents>(
    event: K,
    handler: SerialEvents[K]
  ): () => void {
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

  private startKeepalive(intervalMs = 15000): void {
    this.stopKeepalive();
    this.keepaliveTimer = setInterval(() => {
      if (this.status === "connected") {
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

    if (this.status === "connected" || this.status === "connecting") {
      return;
    }

    this.setStatus("connecting");

    try {
      const serial = (navigator as unknown as { serial: SerialNavigatorLike })
        .serial;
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
        (
          navigator.serial as unknown as EventTarget
        ).addEventListener("disconnect", this.handleDisconnectEvent);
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

  private async cleanupStreams(
    waitReadLoop: boolean,
    sendUnlock: boolean
  ): Promise<void> {
    if (typeof navigator !== "undefined" && "serial" in navigator) {
      (
        navigator.serial as unknown as EventTarget
      ).removeEventListener("disconnect", this.handleDisconnectEvent);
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

    if (this.frameAckResolver) {
      const resolve = this.frameAckResolver;
      this.frameAckResolver = null;
      resolve({ ok: false, msg: "DISCONNECTED" });
    }

    const reader = this.reader;
    this.reader = null;
    if (reader) {
      try {
        await reader.cancel();
      } catch {
        // ignore
      }
      try {
        reader.releaseLock();
      } catch {
        // ignore
      }
    }

    if (waitReadLoop && this.readLoopPromise) {
      try {
        await this.readLoopPromise;
      } catch {
        // ignore
      }
    }
    this.readLoopPromise = null;

    const writer = this.writer;
    this.writer = null;
    if (writer) {
      try {
        await writer.close();
      } catch {
        // ignore
      }
      try {
        writer.releaseLock();
      } catch {
        // ignore
      }
    }

    const port = this.port;
    this.port = null;
    if (port) {
      try {
        await port.close();
      } catch {
        // ignore
      }
    }

    this.lineBuffer = "";
    this.writeQueue = Promise.resolve();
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
          if (line.length > 0) {
            this.handleLine(line);
          }
        }
      }
    } catch {
      if (this.status === "connected" && !this.isDisconnecting) {
        void this.disconnect("Mất kết nối Serial.");
      }
    }
  }

  private handleLine(line: string): void {
    this.emit("line", line);

    if (line === "CFG_MODE_ON") {
      this.emit("cfgMode", true);
      return;
    }

    if (line === "CFG_MODE_OFF") {
      this.emit("cfgMode", false);
      return;
    }

    if (line === "REQ_TIME") {
      if (this.autoReplyReqTime && this.status === "connected") {
        void this.syncClock(new Date(), loadSavedDisplayClockOptions()).catch(
          () => {}
        );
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
      const rtt =
        this.lastPingSentAt > 0 ? performance.now() - this.lastPingSentAt : 0;
      this.emit("pong", Math.round(rtt));
      return;
    }

    if (line.startsWith("KEY_DOWN|")) {
      const idx = Number(line.split("|")[1]);
      if (!Number.isNaN(idx)) {
        this.emit("keyDown", idx);
      }
      return;
    }

    if (line.startsWith("KEY|")) {
      const parts = line.split("|");
      const idx = Number(parts[1]);
      const ev = parts[2]?.trim();
      if (!Number.isNaN(idx) && ev === "DOWN") {
        this.emit("keyDown", idx);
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
    const run = this.writeQueue.then(task, task);
    this.writeQueue = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  private async writeRaw(data: Uint8Array): Promise<void> {
    if (!this.writer || this.status !== "connected") {
      throw new Error("ESP32-S3 chưa được kết nối.");
    }
    await this.writer.write(data);
  }

  public sendLine(command: string): Promise<void> {
    const clean = command.replace(/[\r\n]/g, "");
    return this.enqueueWrite(async () => {
      await this.writeRaw(this.textEncoder.encode(`${clean}\n`));
    });
  }

  public async sendCommand(command: string): Promise<void> {
    await this.sendLine(command);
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
    const b = (v: boolean | undefined, fallback = true) =>
      (v ?? fallback) ? 1 : 0;
    await this.sendLine(
      `WCFG|${b(flags.showWeatherTemp)}|${b(flags.showWeatherHumidity)}|${b(
        flags.showWeatherForecast
      )}|${b(flags.showWeatherClock)}|${b(flags.showWeatherDate)}|${b(
        flags.showWeatherFooter
      )}`
    );
  }

  public async setWifiConfig(ssid: string, password: string): Promise<void> {
    const cleanSsid = ssid.replace(/[\r\n|]/g, "").trim();
    const cleanPass = password.replace(/[\r\n]/g, "");
    if (!cleanSsid) {
      throw new Error("Vui lòng nhập tên Wi-Fi (SSID).");
    }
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
    const temperatureUnit =
      options?.temperatureUnit ?? saved.temperatureUnit ?? "C";

    await this.sendLine(
      `CFG|${layout}|${clockFormat}|${dateFormat}|${showClock ? 1 : 0}|${
        showSeconds ? 1 : 0
      }|${showWifi ? 1 : 0}|${showBattery ? 1 : 0}|${temperatureUnit}`
    );
  }

  public async syncClock(
    now = new Date(),
    options?: SyncClockOptions
  ): Promise<void> {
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

    const weekdays = [
      "SUNDAY",
      "MONDAY",
      "TUESDAY",
      "WEDNESDAY",
      "THURSDAY",
      "FRIDAY",
      "SATURDAY",
    ];

    const safeTime = timeStr.replace(/[\r\n|]/g, " ");
    const safeDate = dateStr.replace(/[\r\n|]/g, " ");
    const weekday = weekdays[now.getDay()];

    await this.sendLine(
      `TIME|${safeTime}|${safeDate}|${weekday}|${layout}|${
        showClock ? 1 : 0
      }|${showSeconds ? 1 : 0}|${showWifi ? 1 : 0}|${showBattery ? 1 : 0}`
    );
  }

  public async setKeyConfig(config: KeyConfig): Promise<void> {
    const safeAction = config.action.replace(/[\r\n|]/g, " ").trim();
    await this.sendLine(`SET_KEY|${config.index}|${safeAction}`);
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
        new Error(
          `Kích thước frame không hợp lệ: ${rgb565Bytes.byteLength} (cần ${expectedSize}).`
        )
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

      await this.writeRaw(this.textEncoder.encode(`FRAME|${expectedSize}\n`));

      const rowBytes = width * 2;
      for (let y = 0; y < height; y += bandRows) {
        const rows = Math.min(bandRows, height - y);
        const start = y * rowBytes;
        const end = start + rows * rowBytes;
        await this.writeRaw(rgb565Bytes.subarray(start, end));
      }

      const ack = await ackPromise;
      if (!ack.ok) {
        throw new Error(`Gửi frame thất bại: ${ack.msg}`);
      }
    });
  }

  public async sendCanvasFrame(
    canvas: HTMLCanvasElement,
    bandRows = DEFAULT_BAND_ROWS
  ): Promise<void> {
    const width = this.deviceInfo?.width ?? DEFAULT_WIDTH;
    const height = this.deviceInfo?.height ?? DEFAULT_HEIGHT;

    const target = document.createElement("canvas");
    target.width = width;
    target.height = height;

    const ctx = target.getContext("2d");
    if (!ctx) throw new Error("Không thể khởi tạo 2D canvas context.");

    ctx.fillStyle = "#000000";
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(canvas, 0, 0, width, height);

    const rgba = ctx.getImageData(0, 0, width, height).data;
    const rgb565 = this.rgbaToRgb565LittleEndian(rgba, width, height);
    await this.sendRgb565Buffer(rgb565, width, height, bandRows);
  }

  public async sendMediaFrame(
    source: HTMLImageElement | HTMLVideoElement,
    bandRows = DEFAULT_BAND_ROWS
  ): Promise<void> {
    const width = this.deviceInfo?.width ?? DEFAULT_WIDTH;
    const height = this.deviceInfo?.height ?? DEFAULT_HEIGHT;

    const target = document.createElement("canvas");
    target.width = width;
    target.height = height;

    const ctx = target.getContext("2d");
    if (!ctx) throw new Error("Không thể khởi tạo 2D canvas context.");

    ctx.fillStyle = "#000000";
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(source, 0, 0, width, height);

    const rgba = ctx.getImageData(0, 0, width, height).data;
    const rgb565 = this.rgbaToRgb565LittleEndian(rgba, width, height);
    await this.sendRgb565Buffer(rgb565, width, height, bandRows);
  }
}

export const macroDeckSerial = new MacroDeckSerialClient();