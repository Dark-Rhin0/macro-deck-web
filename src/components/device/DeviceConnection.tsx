"use client";

import { useEffect, useState } from "react";
import {
  Cable,
  CheckCircle2,
  CircleAlert,
  Cpu,
  Monitor,
  RefreshCw,
  Usb,
  Wifi,
  XCircle,
  Zap,
} from "lucide-react";
import {
  getSavedComPort,
  macroDeckSerial,
  normalizeComPort,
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

  const [message, setMessage] = useState(() =>
    macroDeckSerial.getStatus() === "connected"
      ? "ESP32-S3 successfully identified."
      : "Connect your Macro Deck using USB."
  );
  const [logs, setLogs] = useState<string[]>([]);
  const [comPortInput, setComPortInput] = useState<string>(
    () => getSavedComPort() ?? ""
  );
  const [savingPort, setSavingPort] = useState(false);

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
    let active = true;

    void macroDeckSerial.getAgentConfig().then((cfg) => {
      if (!active || !cfg) return;
      if (typeof cfg.port === "string" && cfg.port.trim().length > 0) {
        const normalized = normalizeComPort(cfg.port) ?? "";
        setComPortInput(normalized);
      }
    });

    const offStatus = macroDeckSerial.on("status", (nextStatus, error) => {
      setStatus(nextStatus);

      if (nextStatus === "connecting") {
        setDevice(null);
        setMessage("Waiting for USB device selection...");
        addLog("Requesting USB serial port...");
        return;
      }

      if (nextStatus === "connected") {
        setMessage("USB connected. Waiting for device identification...");
        addLog(`Serial port opened at ${BAUD_RATE} baud.`);
        return;
      }

      if (nextStatus === "error") {
        const msg = error ?? "Connection failed.";
        setMessage(msg);
        addLog(`Connection error: ${msg}`);
        return;
      }

      setDevice(null);
      setMessage(error ?? "Device disconnected.");
      addLog("USB connection closed.");
    });

    const offDevice = macroDeckSerial.on("deviceInfo", (info) => {
      const mapped = mapDeviceInfo(info);
      setDevice(mapped);
      setStatus("connected");
      setMessage("ESP32-S3 successfully identified.");
      addLog(`Device identified: ${mapped.hardwareProfile}`);
    });

    const offLine = macroDeckSerial.on("line", (line) => {
      addLog(`RX: ${line}`);

      if (line === "HELLO_OK") {
        addLog("ESP32 handshake acknowledged.");
      }
    });

    const offPong = macroDeckSerial.on("pong", (rttMs) => {
      addLog(`Device response: PONG (${rttMs} ms)`);
    });

    return () => {
      active = false;
      offStatus();
      offDevice();
      offLine();
      offPong();
    };
  }, []);

  async function saveAgentComPort(value: string) {
    setSavingPort(true);
    try {
      const { port, synced } = await macroDeckSerial.setComPort(value);
      setComPortInput(port ?? "");
      addLog(
        port
          ? synced
            ? `Saved COM port ${port} to agent config.json.`
            : `Saved COM port ${port} locally (helper offline).`
          : synced
            ? "Cleared COM port in agent config.json."
            : "Cleared COM port locally (helper offline)."
      );
    } finally {
      setSavingPort(false);
    }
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
      if (normalizedSavedPort) {
        await macroDeckSerial.syncAgentConfig({ port: normalizedSavedPort });
      }
      await macroDeckSerial.connect(BAUD_RATE);
      addLog("Sending device handshake...");
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : "Unknown error";
      setStatus("error");
      setMessage(errorMessage);
      addLog(`Connection failed: ${errorMessage}`);
    }
  }

  async function disconnectDevice() {
    addLog("Disconnecting USB device...");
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
      {/* HEADER */}
      <div className="mb-7">
        <div className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#898989]">
          HARDWARE MANAGEMENT
        </div>

        <h1 className="text-[25px] font-normal tracking-tight text-[#fafafa]">
          Device Connection
        </h1>

        <p className="mt-1.5 text-xs text-[#898989]">
          Connect and manage your Macro Deck hardware.
        </p>
      </div>

      {/* CONNECTION STATUS */}
      <section className="mb-5 rounded-xl border border-[#2e2e2e] bg-[#121212] p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-lg border border-[#393939] bg-[#242424]">
              <Usb size={21} className="text-[#3ecf8e]" />
            </div>

            <div>
              <div className="text-sm font-medium text-[#fafafa]">
                USB Serial Connection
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
                  onClick={disconnectDevice}
                  className="md-button-ghost text-[11px]"
                >
                  Disconnect
                </button>
              </>
            )}
          </div>
        </div>

        {/* AGENT COM PORT FOR BACKGROUND RESUME */}
        <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-[#2e2e2e] pt-4">
          <label
            htmlFor="agent-com-port"
            className="text-[11px] text-[#898989]"
          >
            Background agent COM port:
          </label>
          <input
            id="agent-com-port"
            type="text"
            value={comPortInput}
            onChange={(e) => setComPortInput(e.target.value.toUpperCase())}
            placeholder="e.g. COM5"
            className="h-8 w-28 rounded-md border border-[#393939] bg-[#0d0d0d] px-2.5 font-mono text-[11px] text-[#fafafa] outline-none focus:border-[#3ecf8e]"
          />
          <button
            type="button"
            disabled={savingPort}
            onClick={() => void saveAgentComPort(comPortInput)}
            className="md-button-ghost h-8 text-[11px]"
          >
            {savingPort ? "Saving..." : "Save to agent"}
          </button>
          <span className="text-[10px] text-[#898989]">
            Used by agent.py to reopen the port after you close the web app.
          </span>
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

      {/* DEVICE INFORMATION */}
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

        {/* CONNECTION DETAILS */}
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

              <span className="text-[11px] text-[#b4b4b4]">USB Serial</span>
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
              ESP32-S3 · ST7789 · 320 × 240 · 6 keys
            </div>
          </div>
        </section>
      </div>

      {/* SERIAL LOG */}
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

      {/* FOOTER */}
      <div className="mt-5 flex items-center justify-between gap-3 text-[10px] text-[#898989]">
        <span>Macro Deck Device Manager</span>
        <span>Protocol v1 · USB Serial</span>
      </div>
    </div>
  );
}