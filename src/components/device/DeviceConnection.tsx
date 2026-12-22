"use client";

import { useEffect, useState } from "react";
import {
  Cable,
  CheckCircle2,
  CircleAlert,
  CloudSun,
  Cpu,
  Lock,
  Monitor,
  RefreshCw,
  Trash2,
  Usb,
  Wifi,
  XCircle,
  Zap,
} from "lucide-react";
import {
  getSavedComPort,
  macroDeckSerial,
  normalizeComPort,
  setSavedComPort,
  type ConnectionStatus,
  type DeviceInfo as SerialDeviceInfo,
} from "@/lib/macroDeckSerial";

type DeviceInfo = {
  deviceType: string;
  hardwareProfile: string;
  protocolVersion: string;
  displayDriver: string;
  displayWidth: number;
  displayHeight: number;
  keyCount: number;
};

const BAUD_RATE = 2000000;
const DISPLAY_STORAGE_KEY = "macro-deck-display-config-v1";

const WEATHER_PRESETS = [
  { label: "TP.HCM", lat: "10.8065", lon: "106.6075" },
  { label: "Hà Nội", lat: "21.0285", lon: "105.8542" },
  { label: "Đà Nẵng", lat: "16.0544", lon: "108.2022" },
];

function getSavedTemperatureUnit(): "C" | "F" {
  try {
    const raw = localStorage.getItem(DISPLAY_STORAGE_KEY);
    if (!raw) return "C";
    const parsed = JSON.parse(raw) as { temperatureUnit?: string };
    return parsed.temperatureUnit === "F" ? "F" : "C";
  } catch {
    return "C";
  }
}

function mapDeviceInfo(info: SerialDeviceInfo): DeviceInfo {
  return {
    deviceType: info.chip,
    hardwareProfile: info.model,
    protocolVersion: info.version,
    displayDriver: info.panel,
    displayWidth: info.width,
    displayHeight: info.height,
    keyCount: info.keyCount,
  };
}

export default function DeviceConnection() {
  const [status, setStatus] = useState<ConnectionStatus>(() =>
    macroDeckSerial.getStatus()
  );

  const [device, setDevice] = useState<DeviceInfo | null>(() => {
    const existing = macroDeckSerial.getDeviceInfo();
    return existing ? mapDeviceInfo(existing) : null;
  });

  const [keysLocked, setKeysLocked] = useState(
    () => macroDeckSerial.getStatus() === "connected"
  );

  const [message, setMessage] = useState(() =>
    macroDeckSerial.getStatus() === "connected"
      ? "ESP32-S3 successfully identified. Keys locked for web config."
      : "Connect your Macro Deck using USB."
  );
  const [logs, setLogs] = useState<string[]>([]);
  const [comPortInput, setComPortInput] = useState<string>(
    () => getSavedComPort() ?? ""
  );

  const [weatherLat, setWeatherLat] = useState("10.8065");
  const [weatherLon, setWeatherLon] = useState("106.6075");
  const [weatherStatus, setWeatherStatus] = useState(
    "ESP32-S3 fetches weather directly over Wi-Fi (Open-Meteo)."
  );

  const [wifiSsid, setWifiSsid] = useState("");
  const [wifiPassword, setWifiPassword] = useState("");
  const [wifiStatus, setWifiStatus] = useState(
    "Not sent. Credentials are stored in ESP32-S3 NVS only."
  );
  const [savingWifi, setSavingWifi] = useState(false);

  const normalizedSavedPort = normalizeComPort(comPortInput);
  const portName = normalizedSavedPort
    ? normalizedSavedPort
    : status === "connected"
      ? "USB Serial Device"
      : "Unknown USB device";

  function addLog(text: string) {
    const timestamp = new Date().toLocaleTimeString("vi-VN");
    setLogs((previous) =>
      [`[${timestamp}] ${text}`, ...previous].slice(0, 30)
    );
  }

  useEffect(() => {
    const offStatus = macroDeckSerial.on("status", (nextStatus, error) => {
      setStatus(nextStatus);

      if (nextStatus === "connecting") {
        setDevice(null);
        setKeysLocked(false);
        setMessage("Waiting for USB device selection...");
        addLog("Requesting USB serial port...");
        return;
      }

      if (nextStatus === "connected") {
        setMessage("USB connected. Locking keys & identifying device...");
        addLog(`Serial port opened at ${BAUD_RATE} baud.`);
        return;
      }

      if (nextStatus === "error") {
        const msg = error ?? "Connection failed.";
        setKeysLocked(false);
        setMessage(msg);
        addLog(`Connection error: ${msg}`);
        return;
      }

      setDevice(null);
      setKeysLocked(false);
      setMessage(error ?? "Device disconnected. Keys unlocked.");
      addLog("USB connection closed.");
    });

    const offDevice = macroDeckSerial.on("deviceInfo", (info) => {
      const mapped = mapDeviceInfo(info);
      setDevice(mapped);
      setStatus("connected");
      setMessage("ESP32-S3 successfully identified.");
      addLog(`Device identified: ${mapped.hardwareProfile}`);
    });

    const offCfgMode = macroDeckSerial.on("cfgMode", (enabled) => {
      setKeysLocked(enabled);
      addLog(
        enabled
          ? "Web config mode ON (buttons & encoder locked)."
          : "Web config mode OFF (buttons & encoder active)."
      );
    });

    const offLine = macroDeckSerial.on("line", (line) => {
      addLog(`RX: ${line}`);
      if (line === "WEATHER_CFG_OK") {
        setWeatherStatus("Weather coordinates saved to ESP32-S3 NVS.");
      }
    });

    const offPong = macroDeckSerial.on("pong", (rttMs) => {
      addLog(`Device response: PONG (${rttMs} ms)`);
    });

    const offWifiAck = macroDeckSerial.on("wifiAck", (ack) => {
      setWifiStatus(ack.message);
      addLog(
        ack.ok
          ? `Wi-Fi ${ack.type} acknowledged: ${ack.message}`
          : `Wi-Fi error: ${ack.message}`
      );
    });

    return () => {
      offStatus();
      offDevice();
      offCfgMode();
      offLine();
      offPong();
      offWifiAck();
    };
  }, []);

  function handleSaveComPortNote(value: string) {
    const saved = setSavedComPort(value);
    setComPortInput(saved ?? "");
    addLog(
      saved ? `Saved port label ${saved} locally.` : "Cleared local port label."
    );
  }

  async function connectDevice() {
    if (!macroDeckSerial.isSupported()) {
      setStatus("error");
      setMessage(
        "Web Serial API is unavailable. Use Chrome or Edge on HTTPS or localhost."
      );
      addLog("Web Serial API is not supported.");
      return;
    }

    try {
      await macroDeckSerial.connect(BAUD_RATE);
      addLog("Handshake sent & CFG_MODE|1 requested.");
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : "Unknown error";
      setStatus("error");
      setMessage(errorMessage);
      addLog(`Connection failed: ${errorMessage}`);
    }
  }

  async function disconnectDevice() {
    addLog("Sending CFG_MODE|0 & disconnecting USB device...");
    await macroDeckSerial.disconnect("Device disconnected.");
  }

  async function testConnection() {
    if (status !== "connected") return;
    try {
      addLog("TX: PING");
      await macroDeckSerial.ping();
    } catch (error) {
      addLog(
        `Write error: ${
          error instanceof Error ? error.message : "Unknown error"
        }`
      );
    }
  }

  async function handleSaveWeatherCoords(latStr = weatherLat, lonStr = weatherLon) {
    if (status !== "connected") return;
    const lat = Number(latStr);
    const lon = Number(lonStr);
    if (Number.isNaN(lat) || Number.isNaN(lon)) {
      setWeatherStatus("Invalid latitude or longitude.");
      return;
    }
    setWeatherLat(latStr);
    setWeatherLon(lonStr);
    try {
      addLog(`TX: SET_WEATHER|${lat.toFixed(4)}|${lon.toFixed(4)}`);
      await macroDeckSerial.setWeatherCoords(lat, lon);
      setWeatherStatus("Sent coordinates. Waiting for WEATHER_CFG_OK...");
    } catch (error) {
      const msg = error instanceof Error ? error.message : "Failed to send.";
      setWeatherStatus(msg);
    }
  }

  async function handleSwitchWeatherLayout() {
    if (status !== "connected") return;
    const serialWithRaw = macroDeckSerial as unknown as {
      sendRaw?: (cmd: string) => Promise<void>;
      sendCommand?: (cmd: string) => Promise<void>;
    };
    const unit = getSavedTemperatureUnit();
    const cmd = `CFG|weather|24h|DD/MM/YYYY|1|1|1|1|${unit}`;
    try {
      addLog(`TX: ${cmd}`);
      if (typeof serialWithRaw.sendCommand === "function") {
        await serialWithRaw.sendCommand(cmd);
      } else if (typeof serialWithRaw.sendRaw === "function") {
        await serialWithRaw.sendRaw(cmd);
      }
      await macroDeckSerial.setDashboardMode();
    } catch (error) {
      addLog(
        `Layout switch error: ${
          error instanceof Error ? error.message : "Unknown error"
        }`
      );
    }
  }

  async function handleSaveWifi() {
    if (status !== "connected") return;
    const cleanSsid = wifiSsid.trim();
    if (!cleanSsid) {
      setWifiStatus("Please enter a Wi-Fi SSID.");
      return;
    }

    setSavingWifi(true);
    try {
      addLog(`TX: WIFI|${cleanSsid}|***`);
      await macroDeckSerial.setWifiConfig(cleanSsid, wifiPassword);
      setWifiPassword("");
      setWifiStatus("Sent WIFI| command. Waiting for WIFI_OK...");
    } catch (error) {
      const msg = error instanceof Error ? error.message : "Failed to send Wi-Fi.";
      setWifiStatus(msg);
      addLog(`Wi-Fi write error: ${msg}`);
    } finally {
      setSavingWifi(false);
    }
  }

  async function handleClearWifi() {
    if (status !== "connected") return;

    setSavingWifi(true);
    try {
      addLog("TX: CLEAR_WIFI");
      await macroDeckSerial.clearWifiConfig();
      setWifiSsid("");
      setWifiPassword("");
      setWifiStatus("Sent CLEAR_WIFI. Waiting for CLEAR_WIFI_OK...");
    } catch (error) {
      const msg = error instanceof Error ? error.message : "Failed to clear Wi-Fi.";
      setWifiStatus(msg);
      addLog(`Wi-Fi clear error: ${msg}`);
    } finally {
      setSavingWifi(false);
    }
  }

  const statusColor =
    status === "connected"
      ? "text-[#3ecf8e]"
      : status === "connecting"
        ? "text-[#b4b4b4]"
        : status === "error"
          ? "text-red-400"
          : "text-[#898989]";

  const StatusIcon =
    status === "connected"
      ? CheckCircle2
      : status === "error"
        ? XCircle
        : status === "connecting"
          ? RefreshCw
          : Cable;

  return (
    <div className="mx-auto w-full max-w-[1440px]">
      <div className="mb-7">
        <div className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#898989]">
          HARDWARE MANAGEMENT
        </div>

        <h1 className="text-[25px] font-normal tracking-tight text-[#fafafa]">
          Device Connection
        </h1>

        <p className="mt-1.5 text-xs text-[#898989]">
          Direct USB Serial + TinyUSB HID firmware. PC brightness uses host events (PC_BRT|UP/DOWN).
        </p>
      </div>

      <section className="mb-5 rounded-xl border border-[#2e2e2e] bg-[#121212] p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-lg border border-[#393939] bg-[#242424]">
              <Usb size={21} className="text-[#3ecf8e]" />
            </div>

            <div>
              <div className="flex items-center gap-2">
                <span className="text-sm font-medium text-[#fafafa]">
                  USB Serial Connection
                </span>
                {status === "connected" && (
                  <span
                    className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] ${
                      keysLocked
                        ? "border-amber-500/40 bg-amber-500/10 text-amber-300"
                        : "border-[#3ecf8e]/40 bg-[#3ecf8e]/10 text-[#3ecf8e]"
                    }`}
                  >
                    <Lock size={10} />
                    {keysLocked ? "Keys locked" : "HID active"}
                  </span>
                )}
              </div>

              <div className="mt-1 text-[11px] text-[#898989]">
                Web Serial API · {BAUD_RATE.toLocaleString()} baud
              </div>

              <div
                className={`mt-2 flex items-center gap-1.5 text-[11px] ${statusColor}`}
              >
                <StatusIcon size={13} />
                {status === "connected"
                  ? "Device identified"
                  : status === "connecting"
                    ? "Connecting..."
                    : status === "error"
                      ? "Connection error"
                      : "Disconnected"}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            {status === "disconnected" || status === "error" ? (
              <button
                type="button"
                onClick={connectDevice}
                className="md-button-primary text-[11px]"
              >
                <Usb size={14} />
                Connect device
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={testConnection}
                  disabled={status !== "connected"}
                  className="md-button-ghost text-[11px]"
                >
                  <Zap size={14} />
                  Test connection
                </button>

                <button
                  type="button"
                  onClick={() => void handleSwitchWeatherLayout()}
                  disabled={status !== "connected"}
                  className="md-button-ghost text-[11px]"
                >
                  <CloudSun size={14} />
                  Weather UI
                </button>

                <button
                  type="button"
                  onClick={disconnectDevice}
                  className="md-button-ghost text-[11px]"
                >
                  Disconnect
                </button>
              </>
            )}
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-[#2e2e2e] pt-4">
          <label
            htmlFor="local-com-port"
            className="text-[11px] text-[#898989]"
          >
            Port label:
          </label>
          <input
            id="local-com-port"
            type="text"
            value={comPortInput}
            onChange={(e) => setComPortInput(e.target.value.toUpperCase())}
            placeholder="e.g. COM5"
            className="h-8 w-28 rounded-md border border-[#393939] bg-[#0d0d0d] px-2.5 font-mono text-[11px] text-[#fafafa] outline-none focus:border-[#3ecf8e]"
          />
          <button
            type="button"
            onClick={() => handleSaveComPortNote(comPortInput)}
            className="md-button-ghost h-8 text-[11px]"
          >
            Save label
          </button>
          <span className="text-[10px] text-[#898989]">
            Browser remembers the actual USB port via Web Serial permission.
          </span>
        </div>

        <div className="mt-4 border-t border-[#2e2e2e] pt-4">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-medium text-[#fafafa]">
              <CloudSun size={14} className="text-[#3ecf8e]" />
              Wi-Fi Weather Location (lat / lon)
            </div>
            <div className="flex flex-wrap gap-1.5">
              {WEATHER_PRESETS.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  disabled={status !== "connected"}
                  onClick={() => void handleSaveWeatherCoords(preset.lat, preset.lon)}
                  className="rounded border border-[#393939] bg-[#181818] px-2 py-0.5 text-[10px] text-[#b4b4b4] hover:border-[#3ecf8e] hover:text-[#3ecf8e] disabled:opacity-50"
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={weatherLat}
              onChange={(e) => setWeatherLat(e.target.value)}
              disabled={status !== "connected"}
              className="h-8 w-28 rounded-md border border-[#393939] bg-[#0d0d0d] px-2 font-mono text-[11px] text-[#fafafa] outline-none focus:border-[#3ecf8e] disabled:opacity-50"
            />
            <input
              type="text"
              value={weatherLon}
              onChange={(e) => setWeatherLon(e.target.value)}
              disabled={status !== "connected"}
              className="h-8 w-28 rounded-md border border-[#393939] bg-[#0d0d0d] px-2 font-mono text-[11px] text-[#fafafa] outline-none focus:border-[#3ecf8e] disabled:opacity-50"
            />
            <button
              type="button"
              disabled={status !== "connected"}
              onClick={() => void handleSaveWeatherCoords()}
              className="md-button-ghost h-8 text-[11px] disabled:opacity-50"
            >
              Save coords
            </button>
          </div>
          <p className="mt-1.5 text-[10px] text-[#898989]">{weatherStatus}</p>
        </div>

        <div className="mt-4 border-t border-[#2e2e2e] pt-4">
          <div className="mb-2.5 flex items-center gap-2">
            <Wifi size={14} className="text-[#3ecf8e]" />
            <span className="text-xs font-medium text-[#fafafa]">
              Wi-Fi for NTP &amp; Weather (saved in ESP32-S3 NVS)
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={wifiSsid}
              onChange={(e) => setWifiSsid(e.target.value)}
              placeholder="Wi-Fi SSID"
              autoComplete="off"
              disabled={status !== "connected" || savingWifi}
              className="h-8 w-48 rounded-md border border-[#393939] bg-[#0d0d0d] px-2.5 text-[11px] text-[#fafafa] outline-none focus:border-[#3ecf8e] disabled:opacity-50"
            />
            <input
              type="password"
              value={wifiPassword}
              onChange={(e) => setWifiPassword(e.target.value)}
              placeholder="Wi-Fi password"
              autoComplete="new-password"
              disabled={status !== "connected" || savingWifi}
              className="h-8 w-48 rounded-md border border-[#393939] bg-[#0d0d0d] px-2.5 text-[11px] text-[#fafafa] outline-none focus:border-[#3ecf8e] disabled:opacity-50"
            />
            <button
              type="button"
              disabled={status !== "connected" || savingWifi}
              onClick={() => void handleSaveWifi()}
              className="md-button-primary h-8 text-[11px] disabled:opacity-50"
            >
              <Wifi size={13} />
              {savingWifi ? "Sending..." : "Save Wi-Fi"}
            </button>
            <button
              type="button"
              disabled={status !== "connected" || savingWifi}
              onClick={() => void handleClearWifi()}
              className="md-button-ghost h-8 text-[11px] disabled:opacity-50"
            >
              <Trash2 size={13} />
              Clear Wi-Fi
            </button>
          </div>

          <p className="mt-2 text-[10px] text-[#898989]">
            {wifiStatus} (Avoid | in password; not written to SD config.json.)
          </p>
        </div>

        <div className="mt-4 border-t border-[#2e2e2e] pt-4">
          <div className="flex items-start gap-2">
            <CircleAlert
              size={14}
              className="mt-0.5 shrink-0 text-[#898989]"
            />
            <p className="text-[11px] leading-5 text-[#898989]">{message}</p>
          </div>
        </div>
      </section>

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
        <section className="rounded-xl border border-[#2e2e2e] bg-[#121212] p-5">
          <div className="mb-5 flex items-center gap-2">
            <Cpu size={16} className="text-[#3ecf8e]" />
            <h2 className="text-sm font-medium text-[#fafafa]">
              Hardware information
            </h2>
          </div>

          {device ? (
            <div className="space-y-4">
              {[
                ["Device type", device.deviceType],
                ["Hardware profile", device.hardwareProfile],
                ["Protocol version", device.protocolVersion],
                ["Display driver", device.displayDriver],
                [
                  "Resolution",
                  `${device.displayWidth} × ${device.displayHeight}`,
                ],
                ["Physical keys", String(device.keyCount)],
              ].map(([label, value]) => (
                <div
                  key={label}
                  className="flex items-center justify-between gap-3 border-b border-[#2e2e2e] pb-3"
                >
                  <span className="text-[11px] text-[#898989]">{label}</span>
                  <span className="text-right font-mono text-[11px] text-[#b4b4b4]">
                    {value}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <div className="flex min-h-[190px] flex-col items-center justify-center text-center">
              <Monitor size={28} className="mb-3 text-[#4d4d4d]" />
              <div className="text-xs text-[#b4b4b4]">
                No device information
              </div>
              <p className="mt-1 max-w-[250px] text-[10px] leading-5 text-[#898989]">
                Connect your ESP32-S3 to retrieve its hardware profile.
              </p>
            </div>
          )}
        </section>

        <section className="rounded-xl border border-[#2e2e2e] bg-[#121212] p-5">
          <div className="mb-5 flex items-center gap-2">
            <Wifi size={16} className="text-[#3ecf8e]" />
            <h2 className="text-sm font-medium text-[#fafafa]">
              Connection details
            </h2>
          </div>

          <div className="space-y-4">
            <div className="flex items-center justify-between border-b border-[#2e2e2e] pb-3">
              <span className="text-[11px] text-[#898989]">Interface</span>
              <span className="text-[11px] text-[#b4b4b4]">
                USB Serial + HID
              </span>
            </div>

            <div className="flex items-center justify-between border-b border-[#2e2e2e] pb-3">
              <span className="text-[11px] text-[#898989]">Device port</span>
              <span className="font-mono text-[11px] text-[#b4b4b4]">
                {portName}
              </span>
            </div>

            <div className="flex items-center justify-between border-b border-[#2e2e2e] pb-3">
              <span className="text-[11px] text-[#898989]">Baud rate</span>
              <span className="font-mono text-[11px] text-[#b4b4b4]">
                {BAUD_RATE.toLocaleString()}
              </span>
            </div>

            <div className="flex items-center justify-between border-b border-[#2e2e2e] pb-3">
              <span className="text-[11px] text-[#898989]">Handshake</span>
              <span
                className={`text-[11px] ${
                  device ? "text-[#3ecf8e]" : "text-[#898989]"
                }`}
              >
                {device ? "Verified" : "Not verified"}
              </span>
            </div>
          </div>

          <div className="mt-5 rounded-lg border border-[#2e2e2e] bg-[#242424]/50 p-3">
            <div className="mb-2 text-[10px] tracking-[0.12em] text-[#898989]">
              SUPPORTED HARDWARE PROFILE
            </div>
            <div className="font-mono text-[11px] text-[#3ecf8e]">
              ESP32S3_ST7789_6KEY
            </div>
            <div className="mt-1 text-[10px] text-[#898989]">
              ESP32-S3 · ST7789 · 320 × 240 · TinyUSB HID · Wi-Fi NTP &amp; Weather
            </div>
          </div>
        </section>
      </div>

      <section className="mt-5 rounded-xl border border-[#2e2e2e] bg-[#121212] p-5">
        <div className="mb-4 flex items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-medium text-[#fafafa]">
              Serial monitor
            </h2>
            <p className="mt-1 text-[10px] text-[#898989]">
              Incoming and outgoing protocol messages.
            </p>
          </div>

          <button
            type="button"
            onClick={() => setLogs([])}
            className="md-button-ghost text-[10px]"
          >
            Clear logs
          </button>
        </div>

        <div className="h-[220px] overflow-y-auto rounded-lg border border-[#2e2e2e] bg-[#0d0d0d] p-3 font-mono">
          {logs.length > 0 ? (
            <div className="space-y-2">
              {logs.map((log, index) => (
                <div
                  key={`${index}-${log}`}
                  className="break-all text-[10px] leading-4 text-[#b4b4b4]"
                >
                  <span className="mr-2 text-[#3ecf8e]">&gt;</span>
                  {log}
                </div>
              ))}
            </div>
          ) : (
            <div className="flex h-full items-center justify-center text-[10px] text-[#4d4d4d]">
              Waiting for serial activity...
            </div>
          )}
        </div>
      </section>

      <div className="mt-5 flex items-center justify-between gap-3 text-[10px] text-[#898989]">
        <span>Macro Deck Device Manager</span>
        <span>Protocol v2 · USB Serial + HID</span>
      </div>
    </div>
  );
}