"use client";

import { useEffect, useRef, useState } from "react";
import {
  CalendarDays,
  Clock3,
  LayoutDashboard,
  Monitor,
  RotateCcw,
  Save,
  Send,
  Settings2,
  SlidersHorizontal,
  Type,
  Wifi,
  Zap,
  Sun,
  Moon,
} from "lucide-react";
import {
  macroDeckSerial,
  type ConnectionStatus,
  type DisplayLayoutType,
} from "@/lib/macroDeckSerial";

type LayoutType = LayoutTypeAlias;
type LayoutTypeAlias = DisplayLayoutType;

type DisplayConfig = {
  layout: LayoutType;
  title: string;
  subtitle: string;
  showClock: boolean;
  showSeconds: boolean;
  showDate: boolean;
  showStatus: boolean;
  showFooter: boolean;
  showWifi: boolean;
  showBattery: boolean;
  showKeyCount: boolean;
  clockFormat: "24h" | "12h";
  dateFormat: "DD/MM/YYYY" | "MM/DD/YYYY" | "YYYY-MM-DD";
};

const STORAGE_KEY = "macro-deck-display-config-v1";

const defaultConfig: DisplayConfig = {
  layout: "dashboard",
  title: "MACRO DECK",
  subtitle: "CONTROL CENTER",
  showClock: true,
  showSeconds: false,
  showDate: true,
  showStatus: true,
  showFooter: true,
  showWifi: true,
  showBattery: true,
  showKeyCount: true,
  clockFormat: "24h",
  dateFormat: "DD/MM/YYYY",
};

function hasSavedLocalConfig(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) !== null;
  } catch {
    return false;
  }
}

function loadConfig(): DisplayConfig {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);

    if (!raw) return defaultConfig;

    const saved = JSON.parse(raw);

    return {
      ...defaultConfig,
      ...saved,
      showSeconds: saved.showSeconds ?? false,
    };
  } catch {
    return defaultConfig;
  }
}

function applyAgentDisplayPatch(
  base: DisplayConfig,
  rawDisplay: unknown
): DisplayConfig {
  if (!rawDisplay || typeof rawDisplay !== "object") return base;
  const d = rawDisplay as Record<string, unknown>;
  const layout: LayoutType =
    d.layout === "minimal" || d.layout === "system" || d.layout === "dashboard"
      ? d.layout
      : base.layout;
  const clockFormat: "24h" | "12h" =
    d.clockFormat === "12h" || d.clockFormat === "24h"
      ? d.clockFormat
      : base.clockFormat;
  const dateFormat: DisplayConfig["dateFormat"] =
    d.dateFormat === "MM/DD/YYYY" ||
    d.dateFormat === "YYYY-MM-DD" ||
    d.dateFormat === "DD/MM/YYYY"
      ? d.dateFormat
      : base.dateFormat;

  return {
    ...base,
    layout,
    clockFormat,
    dateFormat,
    showClock: typeof d.showClock === "boolean" ? d.showClock : base.showClock,
    showSeconds:
      typeof d.showSeconds === "boolean" ? d.showSeconds : base.showSeconds,
    showWifi: typeof d.showWifi === "boolean" ? d.showWifi : base.showWifi,
    showBattery:
      typeof d.showBattery === "boolean" ? d.showBattery : base.showBattery,
  };
}

function getDateString(format: DisplayConfig["dateFormat"], now = new Date()) {
  const day = String(now.getDate()).padStart(2, "0");
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const year = now.getFullYear();

  if (format === "MM/DD/YYYY") {
    return `${month}/${day}/${year}`;
  }

  if (format === "YYYY-MM-DD") {
    return `${year}-${month}-${day}`;
  }

  return `${day}/${month}/${year}`;
}

function getTimeString(
  format: DisplayConfig["clockFormat"],
  showSeconds: boolean,
  now = new Date()
) {
  const parts = new Intl.DateTimeFormat(
    format === "12h" ? "en-US" : "en-GB",
    {
      hour: "2-digit",
      minute: "2-digit",
      ...(showSeconds ? { second: "2-digit" } : {}),
      hour12: format === "12h",
    }
  ).formatToParts(now);

  const getPart = (type: string) =>
    parts.find((part) => part.type === type)?.value ?? "";

  const hour = getPart("hour");
  const minute = getPart("minute");
  const second = getPart("second");
  const period = getPart("dayPeriod").toUpperCase();

  return {
    time: showSeconds ? `${hour}:${minute}:${second}` : `${hour}:${minute}`,
    period,
  };
}

function PeriodIndicator({ period }: { period: string }) {
  if (!period) return null;

  return (
    <div className="flex items-center gap-1.5 rounded-full border border-[#393939] bg-[#242424] px-2 py-1">
      {period === "AM" ? (
        <Sun size={15} strokeWidth={2.5} className="text-[#3ecf8e]" />
      ) : (
        <Moon size={15} strokeWidth={2.5} className="text-[#3ecf8e]" />
      )}

      <span className="text-[9px] font-medium tracking-wider text-[#3ecf8e]">
        {period}
      </span>
    </div>
  );
}

function PeriodLabel({ period }: { period: string }) {
  if (!period) return null;

  return (
    <span className="mt-0.5 text-[clamp(7px,1.5vw,9px)] font-medium tracking-[0.2em] text-[#898989]">
      {period}
    </span>
  );
}

function Toggle({
  label,
  description,
  checked,
  onChange,
}: {
  label: string;
  description: string;
  checked: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-3 py-3">
      <div className="min-w-0">
        <div className="text-xs text-[#fafafa]">{label}</div>
        <div className="mt-0.5 text-[10px] text-[#898989]">{description}</div>
      </div>

      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        onClick={() => onChange(!checked)}
        className={`relative h-5 w-9 shrink-0 rounded-full border transition ${
          checked
            ? "border-[#3ecf8e] bg-[#3ecf8e]"
            : "border-[#4d4d4d] bg-[#242424]"
        }`}
      >
        <span
          className={`absolute top-[2px] h-3.5 w-3.5 rounded-full bg-[#fafafa] transition-all ${
            checked ? "left-[18px]" : "left-[2px]"
          }`}
        />
      </button>
    </div>
  );
}

function ScreenPreview({
  config,
  isConnected,
}: {
  config: DisplayConfig;
  isConnected: boolean;
}) {
  const [time, setTime] = useState("--:--");
  const [period, setPeriod] = useState("");
  const [date, setDate] = useState("--/--/----");

  useEffect(() => {
    const update = () => {
      const now = new Date();
      const result = getTimeString(config.clockFormat, config.showSeconds, now);

      setTime(result.time);
      setPeriod(result.period);
      setDate(getDateString(config.dateFormat, now));
    };

    update();

    const timer = window.setInterval(update, 1000);

    return () => window.clearInterval(timer);
  }, [config.clockFormat, config.showSeconds, config.dateFormat]);

  const is12Hour = config.clockFormat === "12h";

  return (
    <div className="mx-auto w-full max-w-[480px]">
      <div className="rounded-[19px] border border-[#4d4d4d] bg-[#242424] p-3">
        <div className="rounded-[11px] border border-[#393939] bg-[#121212] p-2">
          <div
            className="relative flex aspect-[4/3] flex-col overflow-hidden rounded-[5px] border border-[#2e2e2e] bg-[#121212] p-[5.5%]"
            style={{ fontFamily: "var(--font-code)" }}
          >
            {/* DASHBOARD */}
            {config.layout === "dashboard" && (
              <>
                <div className="flex items-center justify-between border-b border-[#2e2e2e] pb-[4%]">
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      className={`h-2 w-2 shrink-0 rounded-full ${
                        isConnected ? "bg-[#3ecf8e]" : "bg-[#898989]"
                      }`}
                    />

                    <span className="truncate text-[clamp(7px,1.8vw,10px)] font-medium tracking-[0.12em] text-[#fafafa]">
                      {config.title || "MACRO DECK"}
                    </span>
                  </div>

                  <div className="flex items-center gap-2">
                    {is12Hour && <PeriodIndicator period={period} />}

                    <div className="flex items-center gap-2 text-[#898989]">
                      {config.showWifi && <Wifi size={12} />}
                      {config.showBattery && <Zap size={12} />}
                    </div>
                  </div>
                </div>

                <div className="flex min-h-0 flex-1 flex-col justify-center py-[4%]">
                  {config.showClock && (
                    <div className="flex flex-col items-start">
                      <div className="text-[clamp(18px,5vw,34px)] font-normal tracking-tight text-[#3ecf8e]">
                        {time}
                      </div>

                      {is12Hour && <PeriodLabel period={period} />}
                    </div>
                  )}

                  {config.showDate && (
                    <div className="mt-1 flex items-center gap-1.5 text-[clamp(7px,1.7vw,10px)] text-[#898989]">
                      <CalendarDays size={10} />
                      {date}
                    </div>
                  )}

                  <div className="mt-[7%] grid grid-cols-2 gap-2">
                    {config.showStatus && (
                      <div className="rounded border border-[#393939] bg-[#242424] p-[7%]">
                        <div className="mb-1 text-[clamp(6px,1.4vw,8px)] text-[#898989]">
                          DEVICE
                        </div>

                        <div
                          className={`flex items-center gap-1 text-[clamp(7px,1.7vw,10px)] ${
                            isConnected ? "text-[#3ecf8e]" : "text-[#b4b4b4]"
                          }`}
                        >
                          <span
                            className={`h-1.5 w-1.5 rounded-full ${
                              isConnected ? "bg-[#3ecf8e]" : "bg-[#898989]"
                            }`}
                          />
                          {isConnected ? "ONLINE" : "OFFLINE"}
                        </div>
                      </div>
                    )}

                    {config.showKeyCount && (
                      <div className="rounded border border-[#393939] bg-[#242424] p-[7%]">
                        <div className="mb-1 text-[clamp(6px,1.4vw,8px)] text-[#898989]">
                          MACRO KEYS
                        </div>

                        <div className="text-[clamp(7px,1.7vw,10px)] text-[#b4b4b4]">
                          06 ACTIVE
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                {config.showFooter && (
                  <div className="flex items-center justify-between border-t border-[#2e2e2e] pt-[3%] text-[clamp(6px,1.4vw,8px)] tracking-[0.1em] text-[#898989]">
                    <span className="truncate">
                      {config.subtitle || "CONTROL CENTER"}
                    </span>

                    <span>ESP32-S3</span>
                  </div>
                )}
              </>
            )}

            {/* MINIMAL */}
            {config.layout === "minimal" && (
              <>
                <div className="absolute right-[5.5%] top-[5.5%]">
                  {is12Hour && <PeriodIndicator period={period} />}
                </div>

                <div className="flex h-full flex-col items-center justify-center text-center">
                  {config.showStatus && (
                    <div className="mb-[8%] flex items-center gap-1.5 text-[clamp(6px,1.5vw,9px)] tracking-[0.14em] text-[#898989]">
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${
                          isConnected ? "bg-[#3ecf8e]" : "bg-[#898989]"
                        }`}
                      />
                      {config.title || "MACRO DECK"}
                    </div>
                  )}

                  {config.showClock && (
                    <div className="flex flex-col items-center">
                      <div className="text-[clamp(24px,7vw,44px)] tracking-tight text-[#3ecf8e]">
                        {time}
                      </div>

                      {is12Hour && <PeriodLabel period={period} />}
                    </div>
                  )}

                  {config.showDate && (
                    <div className="mt-2 text-[clamp(7px,1.8vw,10px)] text-[#898989]">
                      {date}
                    </div>
                  )}

                  {config.showFooter && (
                    <div className="absolute bottom-[6%] text-[clamp(6px,1.4vw,8px)] tracking-[0.12em] text-[#898989]">
                      {config.subtitle}
                    </div>
                  )}
                </div>
              </>
            )}

            {/* SYSTEM */}
            {config.layout === "system" && (
              <>
                <div className="flex items-center justify-between border-b border-[#2e2e2e] pb-[4%]">
                  <span className="text-[clamp(7px,1.8vw,10px)] tracking-[0.12em] text-[#fafafa]">
                    {config.title || "SYSTEM"}
                  </span>

                  {is12Hour ? (
                    <PeriodIndicator period={period} />
                  ) : (
                    <Settings2 size={12} className="text-[#3ecf8e]" />
                  )}
                </div>

                <div className="flex flex-1 flex-col justify-center gap-[8%]">
                  {config.showClock && (
                    <div>
                      <div className="mb-1 text-[clamp(6px,1.4vw,8px)] text-[#898989]">
                        LOCAL TIME
                      </div>

                      <div className="text-[clamp(17px,4.5vw,28px)] text-[#3ecf8e]">
                        {time}
                      </div>

                      {is12Hour && <PeriodLabel period={period} />}
                    </div>
                  )}

                  {config.showDate && (
                    <div className="text-[clamp(7px,1.7vw,10px)] text-[#b4b4b4]">
                      {date}
                    </div>
                  )}

                  {config.showStatus && (
                    <div className="flex items-center justify-between border-t border-[#2e2e2e] pt-[4%] text-[clamp(7px,1.6vw,9px)]">
                      <span className="text-[#898989]">CONNECTION</span>
                      <span
                        className={
                          isConnected ? "text-[#3ecf8e]" : "text-[#898989]"
                        }
                      >
                        {isConnected ? "CONNECTED" : "DISCONNECTED"}
                      </span>
                    </div>
                  )}

                  {config.showKeyCount && (
                    <div className="flex items-center justify-between text-[clamp(7px,1.6vw,9px)]">
                      <span className="text-[#898989]">INPUTS</span>
                      <span className="text-[#b4b4b4]">6 KEYS</span>
                    </div>
                  )}
                </div>

                {config.showFooter && (
                  <div className="border-t border-[#2e2e2e] pt-[3%] text-[clamp(6px,1.4vw,8px)] text-[#898989]">
                    {config.subtitle}
                  </div>
                )}
              </>
            )}
          </div>
        </div>

        <div className="mt-3 flex items-center justify-between px-1">
          <span className="text-[9px] tracking-[0.1em] text-[#898989]">
            ST7789 DISPLAY
          </span>

          <span className="font-mono text-[9px] text-[#b4b4b4]">
            320 × 240 PX
          </span>
        </div>
      </div>
    </div>
  );
}

export default function DisplayStudio() {
  const [config, setConfig] = useState<DisplayConfig>(defaultConfig);
  const [loaded, setLoaded] = useState(false);
  const [saved, setSaved] = useState(true);

  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>(() =>
    macroDeckSerial.getStatus()
  );
  const [autoSyncClock, setAutoSyncClock] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [syncNote, setSyncNote] = useState("Ready");

  const configRef = useRef(config);
  configRef.current = config;

  const isConnected = connectionStatus === "connected";

  useEffect(() => {
    let active = true;
    const hadLocal = hasSavedLocalConfig();
    const localCfg = loadConfig();
    setConfig(localCfg);
    setLoaded(true);

    void macroDeckSerial.getAgentConfig().then((agentCfg) => {
      if (!active || !agentCfg) return;
      if (!hadLocal && agentCfg.display) {
        const merged = applyAgentDisplayPatch(localCfg, agentCfg.display);
        setConfig(merged);
        try {
          localStorage.setItem(STORAGE_KEY, JSON.stringify(merged));
        } catch {
          // ignore
        }
      }
    });

    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const offStatus = macroDeckSerial.on("status", (nextStatus) => {
      setConnectionStatus(nextStatus);
    });

    return () => {
      offStatus();
    };
  }, []);

  useEffect(() => {
    if (!isConnected || !autoSyncClock) return;

    const pushClock = async () => {
      try {
        const cfg = configRef.current;
        await macroDeckSerial.syncClock(new Date(), {
          layout: cfg.layout,
          showClock: cfg.showClock,
          showSeconds: cfg.showSeconds,
          showWifi: cfg.showWifi,
          showBattery: cfg.showBattery,
          clockFormat: cfg.clockFormat,
          dateFormat: cfg.dateFormat,
        });
      } catch {
        // Bỏ qua lỗi tạm thời trong vòng lặp đồng bộ
      }
    };

    void pushClock();
    const interval = window.setInterval(() => {
      void pushClock();
    }, 1000);

    return () => window.clearInterval(interval);
  }, [isConnected, autoSyncClock]);

  function updateConfig(patch: Partial<DisplayConfig>) {
    setConfig((previous) => ({ ...previous, ...patch }));
    setSaved(false);
  }

  async function syncDisplayToAgent(cfg: DisplayConfig): Promise<boolean> {
    return macroDeckSerial.syncAgentConfig({
      display: {
        layout: cfg.layout,
        showClock: cfg.showClock,
        showSeconds: cfg.showSeconds,
        showWifi: cfg.showWifi,
        showBattery: cfg.showBattery,
        clockFormat: cfg.clockFormat,
        dateFormat: cfg.dateFormat,
      },
    });
  }

  async function pushDisplayToDevice(cfg: DisplayConfig) {
    const agentSynced = await syncDisplayToAgent(cfg);

    if (
      !macroDeckSerial.isSupported() ||
      macroDeckSerial.getStatus() !== "connected"
    ) {
      setSyncNote(
        agentSynced
          ? "Saved to agent config.json (device offline)"
          : "Device offline (saved locally)"
      );
      return;
    }

    setSyncing(true);
    try {
      await macroDeckSerial.setDashboardMode();
      await macroDeckSerial.syncClock(new Date(), {
        layout: cfg.layout,
        showClock: cfg.showClock,
        showSeconds: cfg.showSeconds,
        showWifi: cfg.showWifi,
        showBattery: cfg.showBattery,
        clockFormat: cfg.clockFormat,
        dateFormat: cfg.dateFormat,
      });
      setSyncNote(
        agentSynced
          ? `${cfg.layout} synced to ESP32 & agent`
          : `${cfg.layout} clock synced`
      );
    } catch (error) {
      setSyncNote(
        error instanceof Error ? error.message : "Failed to push display"
      );
    } finally {
      setSyncing(false);
    }
  }

  function saveConfig() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
      setSaved(true);
      void pushDisplayToDevice(config);
    } catch {
      window.alert("Could not save display configuration.");
    }
  }

  function resetConfig() {
    if (!window.confirm("Reset the display configuration to default?")) {
      return;
    }

    setConfig(defaultConfig);
    setSaved(false);
  }

  return (
    <div className="mx-auto w-full max-w-[1440px]">
      <div className="mb-7 flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#898989]">
            DISPLAY CUSTOMIZATION
          </div>

          <h1 className="text-[25px] font-normal tracking-tight text-[#fafafa]">
            Display Studio
          </h1>

          <p className="mt-1.5 text-xs text-[#898989]">
            Design your dashboard and customize the device screen.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={resetConfig}
            className="md-button-ghost text-[11px]"
          >
            <RotateCcw size={14} />
            Reset
          </button>

          <button
            type="button"
            onClick={() => void pushDisplayToDevice(configRef.current)}
            disabled={!isConnected || syncing}
            className="md-button-ghost text-[11px]"
          >
            <Send size={14} />
            {syncing ? "Sending..." : "Push to ESP32"}
          </button>

          <button
            type="button"
            onClick={saveConfig}
            disabled={!loaded || (saved && !isConnected)}
            className="md-button-primary text-[11px]"
          >
            <Save size={14} />
            {saved ? "Saved" : "Save display"}
          </button>
        </div>
      </div>

      <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#2e2e2e] bg-[#121212] px-4 py-3">
        <div className="flex items-center gap-3">
          <div className="flex h-8 w-8 items-center justify-center rounded-md bg-[#242424] text-[#b4b4b4]">
            <Monitor size={16} />
          </div>

          <div>
            <div className="text-xs text-[#fafafa]">ESP32-S3 · ST7789</div>

            <div className="mt-0.5 text-[10px] text-[#898989]">
              Landscape · 320 × 240 · SPI ·{" "}
              {isConnected ? "CONNECTED" : "OFFLINE"}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setAutoSyncClock((v) => !v)}
            className={`rounded-full border px-3 py-1 text-[10px] transition ${
              autoSyncClock
                ? "border-[#3ecf8e] text-[#3ecf8e]"
                : "border-[#393939] text-[#898989]"
            }`}
          >
            {autoSyncClock ? "Auto clock sync: ON" : "Auto clock sync: OFF"}
          </button>

          <span className="rounded-full border border-[#393939] px-3 py-1 text-[10px] text-[#898989]">
            {saved ? syncNote : "Unsaved changes"}
          </span>
        </div>
      </div>

      <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-[minmax(0,1.15fr)_minmax(340px,0.85fr)]">
        {/* PREVIEW */}
        <section className="rounded-xl border border-[#2e2e2e] bg-[#121212] p-5">
          <div className="mb-5 flex items-center justify-between">
            <div>
              <h2 className="text-sm font-medium text-[#fafafa]">
                Live preview
              </h2>

              <p className="mt-1 text-[10px] text-[#898989]">
                Preview updates as you edit.
              </p>
            </div>

            <div className="flex items-center gap-1.5 text-[10px] text-[#898989]">
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  isConnected ? "bg-[#3ecf8e]" : "bg-[#898989]"
                }`}
              />
              {isConnected ? "LIVE SYNC" : "LOCAL PREVIEW"}
            </div>
          </div>

          <ScreenPreview config={config} isConnected={isConnected} />

          <div className="mt-5 grid grid-cols-3 gap-2">
            <div className="rounded-lg border border-[#2e2e2e] bg-[#242424]/50 p-3">
              <div className="text-[9px] text-[#898989]">RESOLUTION</div>
              <div className="mt-1 text-xs text-[#fafafa]">320 × 240</div>
            </div>

            <div className="rounded-lg border border-[#2e2e2e] bg-[#242424]/50 p-3">
              <div className="text-[9px] text-[#898989]">ORIENTATION</div>
              <div className="mt-1 text-xs text-[#fafafa]">Landscape</div>
            </div>

            <div className="rounded-lg border border-[#2e2e2e] bg-[#242424]/50 p-3">
              <div className="text-[9px] text-[#898989]">DRIVER</div>
              <div className="mt-1 text-xs text-[#fafafa]">ST7789</div>
            </div>
          </div>
        </section>

        {/* SETTINGS */}
        <section className="rounded-xl border border-[#2e2e2e] bg-[#121212] p-5">
          <div className="mb-5 flex items-center gap-2">
            <SlidersHorizontal size={16} className="text-[#3ecf8e]" />

            <div>
              <h2 className="text-sm font-medium text-[#fafafa]">
                Display settings
              </h2>

              <p className="mt-1 text-[10px] text-[#898989]">
                Configure your dashboard elements.
              </p>
            </div>
          </div>

          <div className="mb-5">
            <label className="mb-2 block text-[11px] text-[#b4b4b4]">
              Dashboard layout
            </label>

            <div className="grid grid-cols-3 gap-2">
              {[
                {
                  id: "dashboard" as LayoutType,
                  label: "Dashboard",
                  icon: LayoutDashboard,
                },
                {
                  id: "minimal" as LayoutType,
                  label: "Minimal",
                  icon: Type,
                },
                {
                  id: "system" as LayoutType,
                  label: "System",
                  icon: Settings2,
                },
              ].map((layout) => {
                const Icon = layout.icon;
                const active = config.layout === layout.id;

                return (
                  <button
                    type="button"
                    key={layout.id}
                    onClick={() => updateConfig({ layout: layout.id })}
                    className={`flex flex-col items-center gap-2 rounded-lg border px-2 py-3 transition ${
                      active
                        ? "border-[#3ecf8e] bg-[#3ecf8e]/[0.07] text-[#3ecf8e]"
                        : "border-[#393939] text-[#898989] hover:border-[#4d4d4d] hover:text-[#fafafa]"
                    }`}
                  >
                    <Icon size={18} />
                    <span className="text-[10px]">{layout.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-4 border-t border-[#2e2e2e] pt-5">
            <div>
              <label className="mb-2 block text-[11px] text-[#b4b4b4]">
                Display title
              </label>

              <input
                className="md-input text-xs"
                value={config.title}
                maxLength={24}
                onChange={(event) => updateConfig({ title: event.target.value })}
                placeholder="MACRO DECK"
              />
            </div>

            <div>
              <label className="mb-2 block text-[11px] text-[#b4b4b4]">
                Footer text
              </label>

              <input
                className="md-input text-xs"
                value={config.subtitle}
                maxLength={30}
                onChange={(event) =>
                  updateConfig({ subtitle: event.target.value })
                }
                placeholder="CONTROL CENTER"
              />
            </div>
          </div>

          <div className="mt-5 border-t border-[#2e2e2e] pt-4">
            <div className="mb-1 flex items-center gap-2">
              <Clock3 size={14} className="text-[#898989]" />

              <span className="text-xs font-medium text-[#fafafa]">
                Time and date
              </span>
            </div>

            <div className="grid grid-cols-2 gap-3 pt-3">
              <div>
                <label className="mb-2 block text-[10px] text-[#898989]">
                  Clock format
                </label>

                <select
                  value={config.clockFormat}
                  onChange={(event) =>
                    updateConfig({
                      clockFormat: event.target.value as "24h" | "12h",
                    })
                  }
                  className="md-input text-xs"
                >
                  <option value="24h">24-hour</option>
                  <option value="12h">12-hour</option>
                </select>
              </div>

              <div>
                <label className="mb-2 block text-[10px] text-[#898989]">
                  Date format
                </label>

                <select
                  value={config.dateFormat}
                  onChange={(event) =>
                    updateConfig({
                      dateFormat: event.target
                        .value as DisplayConfig["dateFormat"],
                    })
                  }
                  className="md-input text-xs"
                >
                  <option value="DD/MM/YYYY">DD/MM/YYYY</option>
                  <option value="MM/DD/YYYY">MM/DD/YYYY</option>
                  <option value="YYYY-MM-DD">YYYY-MM-DD</option>
                </select>
              </div>
            </div>
          </div>

          <div className="mt-5 border-t border-[#2e2e2e] pt-4">
            <div className="mb-2 flex items-center gap-2">
              <Settings2 size={14} className="text-[#898989]" />

              <span className="text-xs font-medium text-[#fafafa]">
                Visible elements
              </span>
            </div>

            <div className="divide-y divide-[#2e2e2e]">
              <Toggle
                label="Clock"
                description="Display the current time"
                checked={config.showClock}
                onChange={(value) => updateConfig({ showClock: value })}
              />

              <Toggle
                label="Show seconds"
                description="Display seconds alongside the clock"
                checked={config.showSeconds}
                onChange={(value) => updateConfig({ showSeconds: value })}
              />

              <Toggle
                label="Date"
                description="Display the current date"
                checked={config.showDate}
                onChange={(value) => updateConfig({ showDate: value })}
              />

              <Toggle
                label="Device status"
                description="Show connection state"
                checked={config.showStatus}
                onChange={(value) => updateConfig({ showStatus: value })}
              />

              <Toggle
                label="Footer"
                description="Show footer label"
                checked={config.showFooter}
                onChange={(value) => updateConfig({ showFooter: value })}
              />

              <Toggle
                label="Wi-Fi indicator"
                description="Show a Wi-Fi status icon"
                checked={config.showWifi}
                onChange={(value) => updateConfig({ showWifi: value })}
              />

              <Toggle
                label="Battery indicator"
                description="Show a power indicator"
                checked={config.showBattery}
                onChange={(value) => updateConfig({ showBattery: value })}
              />

              <Toggle
                label="Key count"
                description="Show the number of physical keys"
                checked={config.showKeyCount}
                onChange={(value) => updateConfig({ showKeyCount: value })}
              />
            </div>
          </div>

          <div className="mt-5 flex items-center justify-between border-t border-[#2e2e2e] pt-4">
            <span className="text-[10px] text-[#898989]">
              {saved ? "Configuration saved" : "Unsaved changes"}
            </span>

            <button
              type="button"
              onClick={saveConfig}
              disabled={!loaded || (saved && !isConnected)}
              className="md-button-primary text-[11px]"
            >
              <Save size={13} />
              Save
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}