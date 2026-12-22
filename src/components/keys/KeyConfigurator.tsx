"use client";

import { useEffect, useState } from "react";
import {
  ChevronDown,
  Copy,
  Keyboard,
  Monitor,
  Music2,
  Plus,
  Power,
  RotateCcw,
  Save,
  Send,
  Settings2,
  Sun,
  Type,
  Volume2,
  X,
} from "lucide-react";
import {
  macroDeckSerial,
  type ConnectionStatus,
  type KeyActionName,
  type KeyConfig as SerialKeyConfig,
} from "@/lib/macroDeckSerial";

type ActionType =
  | "shortcut"
  | "text"
  | "media"
  | "power"
  | "brightness"
  | "application"
  | "none";

type KeyConfig = {
  id: number;
  name: string;
  icon: string;
  action: ActionType;
  shortcut: string[];
  text: string;
  mediaAction: string;
  powerAction: "shutdown";
  brightnessAction: "brt_up" | "brt_down";
  application: string;
};

const STORAGE_KEY = "macro-deck-key-config-v1";

const defaultConfigs: KeyConfig[] = [
  {
    id: 1,
    name: "Copy",
    icon: "copy",
    action: "shortcut",
    shortcut: ["CTRL", "C"],
    text: "",
    mediaAction: "play_pause",
    powerAction: "shutdown",
    brightnessAction: "brt_up",
    application: "",
  },
  {
    id: 2,
    name: "Paste",
    icon: "keyboard",
    action: "shortcut",
    shortcut: ["CTRL", "V"],
    text: "",
    mediaAction: "play_pause",
    powerAction: "shutdown",
    brightnessAction: "brt_up",
    application: "",
  },
  {
    id: 3,
    name: "Mute",
    icon: "music",
    action: "media",
    shortcut: [],
    text: "",
    mediaAction: "mute",
    powerAction: "shutdown",
    brightnessAction: "brt_up",
    application: "",
  },
  {
    id: 4,
    name: "Volume Up",
    icon: "volume",
    action: "media",
    shortcut: [],
    text: "",
    mediaAction: "volume_up",
    powerAction: "shutdown",
    brightnessAction: "brt_up",
    application: "",
  },
  {
    id: 5,
    name: "Shutdown",
    icon: "power",
    action: "power",
    shortcut: [],
    text: "",
    mediaAction: "mute",
    powerAction: "shutdown",
    brightnessAction: "brt_up",
    application: "",
  },
  {
    id: 6,
    name: "Brightness +",
    icon: "sun",
    action: "brightness",
    shortcut: [],
    text: "",
    mediaAction: "mute",
    powerAction: "shutdown",
    brightnessAction: "brt_up",
    application: "",
  },
];

const iconOptions = [
  { value: "copy", label: "Copy", Icon: Copy },
  { value: "keyboard", label: "Keyboard", Icon: Keyboard },
  { value: "music", label: "Music", Icon: Music2 },
  { value: "volume", label: "Volume", Icon: Volume2 },
  { value: "power", label: "Power", Icon: Power },
  { value: "sun", label: "Brightness", Icon: Sun },
  { value: "type", label: "Text", Icon: Type },
  { value: "monitor", label: "Monitor", Icon: Monitor },
  { value: "settings", label: "Settings", Icon: Settings2 },
  { value: "plus", label: "Default", Icon: Plus },
];

const shortcutKeys = [
  "CTRL",
  "ALT",
  "SHIFT",
  "WIN",
  "A",
  "B",
  "C",
  "D",
  "E",
  "F",
  "G",
  "H",
  "I",
  "J",
  "K",
  "L",
  "M",
  "N",
  "O",
  "P",
  "Q",
  "R",
  "S",
  "T",
  "U",
  "V",
  "W",
  "X",
  "Y",
  "Z",
  "ENTER",
  "SPACE",
  "TAB",
  "ESC",
  "BACKSPACE",
  "DELETE",
  "UP",
  "DOWN",
  "LEFT",
  "RIGHT",
  "F1",
  "F2",
  "F3",
  "F4",
  "F5",
  "F6",
  "F7",
  "F8",
  "F9",
  "F10",
  "F11",
  "F12",
];

const actionOptions: {
  value: ActionType;
  label: string;
  description: string;
}[] = [
  {
    value: "shortcut",
    label: "Keyboard shortcut",
    description: "HID shortcut (CTRL+V, CTRL+C)",
  },
  {
    value: "media",
    label: "Media / Volume control",
    description: "HID Consumer Control (volume & mute)",
  },
  {
    value: "power",
    label: "System power",
    description: "HID System Power Off (shutdown)",
  },
  {
    value: "brightness",
    label: "TFT backlight PWM",
    description: "Adjust ESP32-S3 TFT_LED brightness",
  },
  {
    value: "text",
    label: "Type text (UI note)",
    description: "Saved locally; firmware HID currently supports shortcuts/media/power",
  },
  {
    value: "application",
    label: "Application (UI note)",
    description: "Saved locally; no background agent is used",
  },
  {
    value: "none",
    label: "No action",
    description: "Leave this key unassigned",
  },
];

const mediaOptions = [
  { value: "volume_up", label: "Volume up" },
  { value: "volume_down", label: "Volume down" },
  { value: "mute", label: "Mute / Unmute" },
  { value: "play_pause", label: "Play / Pause (maps to Mute on v2)" },
  { value: "next_track", label: "Next track (maps to Vol+ on v2)" },
  { value: "previous_track", label: "Previous track (maps to Vol- on v2)" },
];

const brightnessOptions = [
  { value: "brt_up", label: "Brightness + (TFT PWM)" },
  { value: "brt_down", label: "Brightness - (TFT PWM)" },
];

function getIcon(iconName: string) {
  return iconOptions.find((item) => item.value === iconName)?.Icon ?? Plus;
}

function getActionLabel(config: KeyConfig) {
  switch (config.action) {
    case "shortcut":
      return config.shortcut.join(" + ") || "No shortcut";
    case "media":
      return (
        mediaOptions.find((item) => item.value === config.mediaAction)
          ?.label ?? "Media control"
      );
    case "power":
      return "Shutdown (HID Power Off)";
    case "brightness":
      return (
        brightnessOptions.find((item) => item.value === config.brightnessAction)
          ?.label ?? "Brightness"
      );
    case "text":
      return config.text || "Empty text";
    case "application":
      return config.application || "No application";
    default:
      return "Unassigned";
  }
}

function mapKeyConfigToSerial(config: KeyConfig): SerialKeyConfig {
  const index = config.id - 1;
  let action: KeyActionName = "NONE";

  switch (config.action) {
    case "shortcut": {
      const keys = config.shortcut.map((k) => k.toUpperCase());
      if (keys.includes("CTRL") && keys.includes("V")) {
        action = "PASTE";
      } else if (keys.includes("CTRL") && keys.includes("C")) {
        action = "COPY";
      } else {
        action = "NONE";
      }
      break;
    }
    case "media": {
      if (config.mediaAction === "volume_up" || config.mediaAction === "next_track") {
        action = "VOL_UP";
      } else if (
        config.mediaAction === "volume_down" ||
        config.mediaAction === "previous_track"
      ) {
        action = "VOL_DOWN";
      } else {
        action = "MUTE";
      }
      break;
    }
    case "power":
      action = "SHUTDOWN";
      break;
    case "brightness":
      action = config.brightnessAction === "brt_down" ? "BRT_DOWN" : "BRT_UP";
      break;
    default:
      action = "NONE";
      break;
  }

  return {
    index,
    label: config.name,
    action,
  };
}

function loadConfigs(): KeyConfig[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaultConfigs;

    const parsed = JSON.parse(raw);

    if (!Array.isArray(parsed) || parsed.length !== 6) {
      return defaultConfigs;
    }

    return defaultConfigs.map((defaultConfig, index) => ({
      ...defaultConfig,
      ...parsed[index],
      id: defaultConfig.id,
      shortcut: Array.isArray(parsed[index]?.shortcut)
        ? parsed[index].shortcut
        : defaultConfig.shortcut,
      powerAction: "shutdown",
      brightnessAction:
        parsed[index]?.brightnessAction === "brt_down" ? "brt_down" : "brt_up",
    }));
  } catch {
    return defaultConfigs;
  }
}

export default function KeyConfigurator() {
  const [configs, setConfigs] = useState<KeyConfig[]>(defaultConfigs);
  const [selectedKey, setSelectedKey] = useState(1);
  const [loaded, setLoaded] = useState(false);
  const [saved, setSaved] = useState(true);

  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>(() =>
    macroDeckSerial.getStatus()
  );
  const [syncing, setSyncing] = useState(false);
  const [syncNote, setSyncNote] = useState("Local configuration");
  const [pressedKeyId, setPressedKeyId] = useState<number | null>(null);
  const [lastTrigger, setLastTrigger] = useState<string | null>(null);

  const isConnected = connectionStatus === "connected";

  useEffect(() => {
    setConfigs(loadConfigs());
    setLoaded(true);
  }, []);

  useEffect(() => {
    const offStatus = macroDeckSerial.on("status", (nextStatus) => {
      setConnectionStatus(nextStatus);
    });

    let pressTimeout: number | undefined;
    const offKeyDown = macroDeckSerial.on("keyDown", (rawIndex) => {
      const normalizedId =
        rawIndex >= 1 && rawIndex <= 6 ? rawIndex : rawIndex + 1;
      if (normalizedId < 1 || normalizedId > 6) return;

      setSelectedKey(normalizedId);
      setPressedKeyId(normalizedId);
      setLastTrigger(
        `KEY ${normalizedId} at ${new Date().toLocaleTimeString("vi-VN")}`
      );

      window.clearTimeout(pressTimeout);
      pressTimeout = window.setTimeout(() => {
        setPressedKeyId(null);
      }, 350);
    });

    return () => {
      offStatus();
      offKeyDown();
      window.clearTimeout(pressTimeout);
    };
  }, []);

  const currentConfig = configs[selectedKey - 1];

  function updateConfig(patch: Partial<KeyConfig>) {
    setConfigs((previous) =>
      previous.map((config) =>
        config.id === selectedKey ? { ...config, ...patch } : config
      )
    );
    setSaved(false);
  }

  async function syncConfigsToDevice(targetConfigs: KeyConfig[]) {
    if (
      !macroDeckSerial.isSupported() ||
      macroDeckSerial.getStatus() !== "connected"
    ) {
      setSyncNote("Local configuration · Not synchronized with hardware");
      return;
    }

    setSyncing(true);
    try {
      for (const cfg of targetConfigs) {
        await macroDeckSerial.setKeyConfig(mapKeyConfigToSerial(cfg));
      }
      setSyncNote("Synchronized with ESP32-S3 (HID NVS)");
    } catch (error) {
      setSyncNote(
        error instanceof Error ? error.message : "Failed to sync keys"
      );
    } finally {
      setSyncing(false);
    }
  }

  function saveConfigs() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(configs));
      setSaved(true);
      void syncConfigsToDevice(configs);
    } catch {
      alert("Could not save configuration in this browser.");
    }
  }

  function resetConfigs() {
    const confirmed = window.confirm(
      "Reset all six keys to their default configuration?"
    );

    if (!confirmed) return;

    setConfigs(defaultConfigs);
    setSaved(false);
  }

  function toggleShortcut(key: string) {
    const exists = currentConfig.shortcut.includes(key);

    const next = exists
      ? currentConfig.shortcut.filter((item) => item !== key)
      : [...currentConfig.shortcut, key];

    updateConfig({ shortcut: next });
  }

  const SelectedIcon = getIcon(currentConfig.icon);

  return (
    <div className="mx-auto w-full max-w-[1440px]">
      <div className="mb-7 flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#898989]">
            INPUT CONFIGURATION
          </div>
          <h1 className="text-[25px] font-normal tracking-tight text-[#fafafa]">
            Key Configurator
          </h1>
          <p className="mt-1.5 text-xs text-[#898989]">
            Assign TinyUSB HID shortcuts, volume, power, and TFT backlight actions.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={resetConfigs}
            className="md-button-ghost text-[11px]"
          >
            <RotateCcw size={14} />
            Reset
          </button>

          <button
            type="button"
            onClick={() => void syncConfigsToDevice(configs)}
            disabled={!isConnected || syncing}
            className="md-button-ghost text-[11px]"
          >
            <Send size={14} />
            {syncing ? "Syncing..." : "Sync to ESP32"}
          </button>

          <button
            type="button"
            onClick={saveConfigs}
            disabled={!loaded || (saved && !isConnected)}
            className="md-button-primary text-[11px]"
          >
            <Save size={14} />
            {saved ? "Saved" : "Save configuration"}
          </button>
        </div>
      </div>

      <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#2e2e2e] bg-[#121212] px-4 py-3">
        <div className="flex items-center gap-3">
          <div className="flex h-8 w-8 items-center justify-center rounded-md bg-[#242424] text-[#b4b4b4]">
            <Monitor size={16} />
          </div>
          <div>
            <div className="text-xs text-[#fafafa]">
              ESP32-S3 · 6-key HID profile
            </div>
            <div className="mt-0.5 text-[10px] text-[#898989]">
              {isConnected
                ? syncNote
                : "Local configuration · Not synchronized with hardware"}
              {lastTrigger ? ` · Last press: ${lastTrigger}` : ""}
            </div>
          </div>
        </div>

        <span
          className={`rounded-full border px-3 py-1 text-[10px] ${
            isConnected
              ? "border-[#3ecf8e]/50 text-[#3ecf8e]"
              : "border-[#393939] text-[#898989]"
          }`}
        >
          {saved ? "All changes saved" : "Unsaved changes"}
        </span>
      </div>

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,0.85fr)_minmax(0,1.4fr)]">
        {/* KEY LIST */}
        <section className="rounded-xl border border-[#2e2e2e] bg-[#121212] p-5">
          <div className="mb-4 flex items-center justify-between">
            <div>
              <h2 className="text-sm font-medium text-[#fafafa]">
                Physical keys
              </h2>
              <p className="mt-1 text-[10px] text-[#898989]">
                Select a key to edit its action.
              </p>
            </div>
            <span className="font-mono text-[10px] text-[#898989]">
              06 KEYS
            </span>
          </div>

          <div className="grid grid-cols-3 gap-2">
            {configs.map((config) => {
              const Icon = getIcon(config.icon);
              const active = selectedKey === config.id;
              const pressed = pressedKeyId === config.id;

              return (
                <button
                  key={config.id}
                  type="button"
                  onClick={() => setSelectedKey(config.id)}
                  className={`flex min-h-[105px] flex-col items-center justify-center rounded-lg border p-3 transition ${
                    pressed
                      ? "scale-[0.98] border-[#3ecf8e] bg-[#3ecf8e]/20"
                      : active
                        ? "border-[#3ecf8e] bg-[#3ecf8e]/[0.07]"
                        : "border-[#393939] bg-[#242424]/50 hover:border-[#4d4d4d]"
                  }`}
                >
                  <div
                    className={`mb-2 flex h-9 w-9 items-center justify-center rounded-lg ${
                      active || pressed
                        ? "bg-[#3ecf8e]/10 text-[#3ecf8e]"
                        : "bg-[#2e2e2e] text-[#b4b4b4]"
                    }`}
                  >
                    <Icon size={17} strokeWidth={1.6} />
                  </div>

                  <span
                    className={`text-[11px] ${
                      active || pressed ? "text-[#3ecf8e]" : "text-[#fafafa]"
                    }`}
                  >
                    KEY {config.id}
                  </span>

                  <span className="mt-1 max-w-full truncate text-[9px] text-[#898989]">
                    {config.name}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="mt-5 border-t border-[#2e2e2e] pt-4">
            <div className="mb-2 text-[10px] font-medium tracking-[0.12em] text-[#898989]">
              SELECTED KEY
            </div>
            <div className="flex items-center gap-3">
              <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-[#3ecf8e]/25 bg-[#3ecf8e]/10 text-[#3ecf8e]">
                <SelectedIcon size={17} />
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-xs text-[#fafafa]">
                  KEY {selectedKey} · {currentConfig.name}
                </div>
                <div className="mt-0.5 truncate text-[10px] text-[#898989]">
                  {getActionLabel(currentConfig)}
                </div>
              </div>
              <span className="font-mono text-[10px] text-[#898989]">
                {String(selectedKey).padStart(2, "0")}
              </span>
            </div>
          </div>
        </section>

        {/* CONFIGURATION EDITOR */}
        <section className="rounded-xl border border-[#2e2e2e] bg-[#121212] p-5">
          <div className="mb-5 flex items-center justify-between">
            <div>
              <h2 className="text-sm font-medium text-[#fafafa]">
                Action settings
              </h2>
              <p className="mt-1 text-[10px] text-[#898989]">
                Customize the behavior of KEY {selectedKey}.
              </p>
            </div>
            <span className="rounded-md border border-[#393939] px-2 py-1 font-mono text-[10px] text-[#b4b4b4]">
              KEY_{selectedKey}
            </span>
          </div>

          <div className="space-y-5">
            <div>
              <label className="mb-2 block text-[11px] text-[#b4b4b4]">
                Key name
              </label>
              <input
                className="md-input text-xs"
                value={currentConfig.name}
                maxLength={24}
                onChange={(event) =>
                  updateConfig({ name: event.target.value })
                }
                placeholder="Enter a key name"
              />
            </div>

            <div>
              <label className="mb-2 block text-[11px] text-[#b4b4b4]">
                Key icon
              </label>
              <div className="grid grid-cols-5 gap-2 sm:grid-cols-10">
                {iconOptions.map(({ value, label, Icon }) => {
                  const active = currentConfig.icon === value;

                  return (
                    <button
                      key={value}
                      type="button"
                      title={label}
                      aria-label={label}
                      onClick={() => updateConfig({ icon: value })}
                      className={`flex h-10 items-center justify-center rounded-lg border transition ${
                        active
                          ? "border-[#3ecf8e] bg-[#3ecf8e]/10 text-[#3ecf8e]"
                          : "border-[#393939] text-[#898989] hover:border-[#4d4d4d] hover:text-[#fafafa]"
                      }`}
                    >
                      <Icon size={17} />
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <label className="mb-2 block text-[11px] text-[#b4b4b4]">
                Action type
              </label>
              <div className="relative">
                <select
                  value={currentConfig.action}
                  onChange={(event) =>
                    updateConfig({
                      action: event.target.value as ActionType,
                    })
                  }
                  className="md-input appearance-none pr-9 text-xs"
                >
                  {actionOptions.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
                <ChevronDown
                  size={15}
                  className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[#898989]"
                />
              </div>
              <p className="mt-1.5 text-[10px] text-[#898989]">
                {
                  actionOptions.find(
                    (option) => option.value === currentConfig.action
                  )?.description
                }
              </p>
            </div>

            {currentConfig.action === "shortcut" && (
              <div>
                <div className="mb-2 flex items-center justify-between">
                  <label className="text-[11px] text-[#b4b4b4]">
                    Keyboard combination
                  </label>
                  <button
                    type="button"
                    onClick={() => updateConfig({ shortcut: [] })}
                    className="text-[10px] text-[#898989] hover:text-[#fafafa]"
                  >
                    Clear
                  </button>
                </div>

                <div className="mb-3 flex min-h-12 flex-wrap items-center gap-2 rounded-lg border border-[#393939] bg-[#121212] p-2">
                  {currentConfig.shortcut.length > 0 ? (
                    currentConfig.shortcut.map((key) => (
                      <span
                        key={key}
                        className="flex items-center gap-1 rounded-md border border-[#4d4d4d] bg-[#242424] px-2 py-1 font-mono text-[10px] text-[#fafafa]"
                      >
                        {key}
                        <button
                          type="button"
                          aria-label={`Remove ${key}`}
                          onClick={() => toggleShortcut(key)}
                          className="text-[#898989] hover:text-[#fafafa]"
                        >
                          <X size={11} />
                        </button>
                      </span>
                    ))
                  ) : (
                    <span className="px-1 text-[10px] text-[#898989]">
                      Select keys below
                    </span>
                  )}
                </div>

                <div className="mb-2 text-[10px] text-[#898989]">
                  Available keys
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {shortcutKeys.map((key) => {
                    const active = currentConfig.shortcut.includes(key);

                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => toggleShortcut(key)}
                        className={`rounded-md border px-2 py-1.5 font-mono text-[9px] transition ${
                          active
                            ? "border-[#3ecf8e] bg-[#3ecf8e]/10 text-[#3ecf8e]"
                            : "border-[#393939] bg-[#242424] text-[#b4b4b4] hover:border-[#4d4d4d]"
                        }`}
                      >
                        {key}
                      </button>
                    );
                  })}
                </div>
                <p className="mt-2 text-[10px] text-[#898989]">
                  Firmware v2 maps CTRL+C -&gt; COPY and CTRL+V -&gt; PASTE.
                </p>
              </div>
            )}

            {currentConfig.action === "media" && (
              <div>
                <label className="mb-2 block text-[11px] text-[#b4b4b4]">
                  Media action
                </label>
                <select
                  value={currentConfig.mediaAction}
                  onChange={(event) =>
                    updateConfig({ mediaAction: event.target.value })
                  }
                  className="md-input text-xs"
                >
                  {mediaOptions.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {currentConfig.action === "power" && (
              <div className="rounded-lg border border-[#393939] bg-[#242424]/40 p-4 text-[11px] text-[#b4b4b4]">
                Sends <span className="font-mono text-[#3ecf8e]">SHUTDOWN</span>{" "}
                (USB HID System Power Off). Make sure your OS power button policy
                allows shutdown.
              </div>
            )}

            {currentConfig.action === "brightness" && (
              <div>
                <label className="mb-2 block text-[11px] text-[#b4b4b4]">
                  Brightness action
                </label>
                <select
                  value={currentConfig.brightnessAction}
                  onChange={(event) =>
                    updateConfig({
                      brightnessAction: event.target.value as
                        | "brt_up"
                        | "brt_down",
                    })
                  }
                  className="md-input text-xs"
                >
                  {brightnessOptions.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {currentConfig.action === "text" && (
              <div>
                <label className="mb-2 block text-[11px] text-[#b4b4b4]">
                  Text content
                </label>
                <textarea
                  value={currentConfig.text}
                  onChange={(event) =>
                    updateConfig({ text: event.target.value })
                  }
                  rows={5}
                  maxLength={1000}
                  placeholder="Enter the text that this key should type..."
                  className="md-input resize-y text-xs"
                />
                <div className="mt-1 text-right text-[10px] text-[#898989]">
                  {currentConfig.text.length} / 1000
                </div>
              </div>
            )}

            {currentConfig.action === "application" && (
              <div>
                <label className="mb-2 block text-[11px] text-[#b4b4b4]">
                  Application name or path
                </label>
                <input
                  value={currentConfig.application}
                  onChange={(event) =>
                    updateConfig({ application: event.target.value })
                  }
                  className="md-input text-xs"
                  placeholder="e.g. notepad.exe"
                />
                <p className="mt-2 text-[10px] leading-5 text-[#898989]">
                  Stored locally only. Without a desktop agent, firmware HID
                  cannot launch arbitrary PC executables.
                </p>
              </div>
            )}

            {currentConfig.action === "none" && (
              <div className="rounded-lg border border-dashed border-[#393939] px-4 py-8 text-center">
                <Plus size={20} className="mx-auto mb-2 text-[#898989]" />
                <div className="text-xs text-[#b4b4b4]">
                  No action assigned
                </div>
                <p className="mt-1 text-[10px] text-[#898989]">
                  Choose an action type above to configure this key.
                </p>
              </div>
            )}
          </div>

          <div className="mt-6 flex items-center justify-between border-t border-[#2e2e2e] pt-4">
            <span className="text-[10px] text-[#898989]">
              Changes are applied to the local preview.
            </span>
            <button
              type="button"
              onClick={saveConfigs}
              disabled={!loaded || (saved && !isConnected)}
              className="md-button-primary text-[11px]"
            >
              <Save size={13} />
              Save
            </button>
          </div>
        </section>
      </div>

      <div className="mt-5 rounded-xl border border-[#2e2e2e] bg-[#121212] p-5">
        <div className="mb-4 flex items-center justify-between">
          <div>
            <h2 className="text-sm font-medium text-[#fafafa]">
              Configuration summary
            </h2>
            <p className="mt-1 text-[10px] text-[#898989]">
              Overview of all six configured keys.
            </p>
          </div>
          <span className="font-mono text-[10px] text-[#898989]">
            HID-READY
          </span>
        </div>

        <div className="divide-y divide-[#2e2e2e]">
          {configs.map((config) => (
            <button
              key={config.id}
              type="button"
              onClick={() => setSelectedKey(config.id)}
              className="flex w-full items-center gap-3 py-3 text-left transition hover:bg-[#242424]/40"
            >
              <span className="w-12 font-mono text-[10px] text-[#898989]">
                KEY {config.id}
              </span>
              <span className="min-w-0 flex-1 truncate text-xs text-[#fafafa]">
                {config.name}
              </span>
              <span className="max-w-[45%] truncate text-[10px] text-[#898989]">
                {getActionLabel(config)}
              </span>
              <ChevronDown
                size={13}
                className="rotate-[-90deg] text-[#898989]"
              />
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}