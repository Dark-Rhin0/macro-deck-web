"use client";

import { useEffect, useState } from "react";
import {
  ArrowRight,
  Check,
  ChevronRight,
  Circle,
  Clock3,
  Code2,
  Image as ImageIcon,
  Layers3,
  Monitor,
  Settings2,
  Usb,
  Zap,
} from "lucide-react";

import Sidebar, { type PageId } from "./Sidebar";
import Header from "./Header";
import KeyConfigurator from "../keys/KeyConfigurator";
import DisplayStudio from "../display/DisplayStudio";
import MediaLibrary from "../media/MediaLibrary";
import DeviceConnection from "../device/DeviceConnection";
import {
  macroDeckSerial,
  type ConnectionStatus,
} from "@/lib/macroDeckSerial";

function SectionHeading({
  eyebrow,
  title,
  description,
  action,
}: {
  eyebrow: string;
  title: string;
  description: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="mb-7 flex flex-wrap items-end justify-between gap-4">
      <div>
        <div className="mb-2 text-[10px] font-medium tracking-[0.16em] text-[#898989]">
          {eyebrow}
        </div>
        <h1 className="text-[25px] font-normal tracking-tight text-[#fafafa]">
          {title}
        </h1>
        <p className="mt-1.5 text-xs text-[#898989]">{description}</p>
      </div>
      {action}
    </div>
  );
}

function DevicePreview({
  selectedKey,
  onSelectKey,
  isConnected,
}: {
  selectedKey: number;
  onSelectKey: (key: number) => void;
  isConnected: boolean;
}) {
  return (
    <div className="rounded-xl border border-[#393939] bg-[#242424] p-4">
      <div className="mb-4 flex items-center justify-between">
        <div>
          <div className="text-xs font-medium text-[#fafafa]">
            Device preview
          </div>
          <div className="mt-1 text-[10px] text-[#898989]">
            ESP32-S3 · ST7789 · 320 × 240
          </div>
        </div>
        <span
          className={`rounded-full border px-2.5 py-1 text-[10px] ${
            isConnected
              ? "border-[#3ecf8e]/50 text-[#3ecf8e]"
              : "border-[#393939] text-[#898989]"
          }`}
        >
          {isConnected ? "Connected" : "Offline preview"}
        </span>
      </div>

      <div className="mx-auto max-w-[430px] rounded-[18px] border border-[#4d4d4d] bg-[#121212] p-3">
        <div className="overflow-hidden rounded-[9px] border border-[#393939] bg-[#121212]">
          <div className="flex h-7 items-center justify-between border-b border-[#2e2e2e] px-3">
            <div className="flex items-center gap-1.5">
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  isConnected ? "bg-[#3ecf8e]" : "bg-[#898989]"
                }`}
              />
              <span className="text-[8px] tracking-[0.12em] text-[#b4b4b4]">
                MACRO DECK
              </span>
            </div>
            <span className="font-mono text-[8px] text-[#898989]">
              20:48
            </span>
          </div>

          <div className="grid aspect-[4/3] grid-cols-3 grid-rows-2 gap-2 p-3">
            {Array.from({ length: 6 }, (_, index) => {
              const keyNumber = index + 1;
              const selected = selectedKey === keyNumber;

              return (
                <button
                  type="button"
                  key={keyNumber}
                  onClick={() => onSelectKey(keyNumber)}
                  className={`flex flex-col items-center justify-center gap-2 rounded-md border transition ${
                    selected
                      ? "border-[#3ecf8e] bg-[#3ecf8e]/10"
                      : "border-[#393939] bg-[#242424] hover:border-[#4d4d4d]"
                  }`}
                >
                  <div
                    className={`flex h-7 w-7 items-center justify-center rounded-md ${
                      selected
                        ? "bg-[#3ecf8e]/15 text-[#3ecf8e]"
                        : "bg-[#2e2e2e] text-[#898989]"
                    }`}
                  >
                    {keyNumber === 1 ? (
                      <Monitor size={14} />
                    ) : keyNumber === 2 ? (
                      <ImageIcon size={14} />
                    ) : keyNumber === 3 ? (
                      <Code2 size={14} />
                    ) : keyNumber === 4 ? (
                      <Zap size={14} />
                    ) : keyNumber === 5 ? (
                      <Layers3 size={14} />
                    ) : (
                      <Settings2 size={14} />
                    )}
                  </div>
                  <span
                    className={`text-[8px] ${
                      selected ? "text-[#3ecf8e]" : "text-[#898989]"
                    }`}
                  >
                    KEY {keyNumber}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="mt-3 flex items-center justify-center gap-2">
          <span className="h-1.5 w-1.5 rounded-full bg-[#4d4d4d]" />
          <span className="text-[9px] tracking-[0.1em] text-[#898989]">
            6-KEY MACRO DECK
          </span>
        </div>
      </div>

      <div className="mt-4 flex items-center justify-between border-t border-[#393939] pt-3">
        <span className="text-[10px] text-[#898989]">
          Click a key to select it
        </span>
        <span className="font-mono text-[10px] text-[#b4b4b4]">
          {String(selectedKey).padStart(2, "0")} / 06
        </span>
      </div>
    </div>
  );
}

function OverviewPage({
  onNavigate,
  status,
  deviceModel,
}: {
  onNavigate: (page: PageId) => void;
  status: ConnectionStatus;
  deviceModel: string;
}) {
  const [selectedKey, setSelectedKey] = useState(1);
  const isConnected = status === "connected";

  return (
    <div className="mx-auto w-full max-w-[1440px]">
      <SectionHeading
        eyebrow="YOUR WORKSPACE"
        title="Overview"
        description="Configure your macro deck, customize its display and manage key actions."
        action={
          <button
            type="button"
            onClick={() => onNavigate("device")}
            className="md-button-primary text-xs"
          >
            <Usb size={15} />
            {isConnected ? "Manage device" : "Connect a device"}
          </button>
        }
      />

      <div className="mb-6 grid grid-cols-1 gap-3 md:grid-cols-3">
        <div className="rounded-xl border border-[#2e2e2e] bg-[#121212] p-4">
          <div className="mb-4 flex items-center justify-between">
            <span className="text-[11px] text-[#898989]">Device status</span>
            <Usb
              size={16}
              className={isConnected ? "text-[#3ecf8e]" : "text-[#898989]"}
            />
          </div>
          <div className="flex items-center gap-2">
            <Circle
              size={9}
              className={
                isConnected
                  ? "fill-[#3ecf8e] text-[#3ecf8e]"
                  : "fill-[#898989] text-[#898989]"
              }
            />
            <span className="text-lg font-normal text-[#fafafa]">
              {isConnected
                ? "Connected"
                : status === "connecting"
                  ? "Connecting..."
                  : "Disconnected"}
            </span>
          </div>
          <div className="mt-2 text-[10px] text-[#898989]">
            {isConnected
              ? `Active session: ${deviceModel || "ESP32-S3"}`
              : "No USB device detected in this browser session"}
          </div>
        </div>

        <div className="rounded-xl border border-[#2e2e2e] bg-[#121212] p-4">
          <div className="mb-4 flex items-center justify-between">
            <span className="text-[11px] text-[#898989]">Hardware profile</span>
            <CpuIcon />
          </div>
          <div className="text-lg font-normal text-[#fafafa]">
            {deviceModel || "ESP32-S3"}
          </div>
          <div className="mt-2 text-[10px] text-[#898989]">
            ST7789 · 320 × 240 · 6 keys
          </div>
        </div>

        <div className="rounded-xl border border-[#2e2e2e] bg-[#121212] p-4">
          <div className="mb-4 flex items-center justify-between">
            <span className="text-[11px] text-[#898989]">Configuration</span>
            <Layers3 size={16} className="text-[#898989]" />
          </div>
          <div className="text-lg font-normal text-[#fafafa]">
            Local workspace
          </div>
          <div className="mt-2 text-[10px] text-[#898989]">
            Saved in localStorage &amp; IndexedDB
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1.35fr)_minmax(340px,0.9fr)]">
        <div className="space-y-5">
          <div className="rounded-xl border border-[#2e2e2e] bg-[#121212] p-5">
            <div className="mb-5 flex items-center justify-between">
              <div>
                <h2 className="text-sm font-medium text-[#fafafa]">
                  Quick setup
                </h2>
                <p className="mt-1 text-[11px] text-[#898989]">
                  Start customizing your macro deck.
                </p>
              </div>
              <span className="rounded-full border border-[#393939] px-2.5 py-1 text-[10px] text-[#898989]">
                4 steps
              </span>
            </div>

            <div className="space-y-2">
              {[
                {
                  number: "01",
                  title: "Connect your device",
                  detail: "Connect an ESP32-S3 using USB.",
                  page: "device" as PageId,
                  icon: Usb,
                },
                {
                  number: "02",
                  title: "Customize the display",
                  detail: "Set up your dashboard and screen layout.",
                  page: "display" as PageId,
                  icon: Monitor,
                },
                {
                  number: "03",
                  title: "Configure your keys",
                  detail: "Assign shortcuts and actions to each key.",
                  page: "keys" as PageId,
                  icon: Settings2,
                },
                {
                  number: "04",
                  title: "Add your media",
                  detail: "Manage images and GIF assets.",
                  page: "media" as PageId,
                  icon: ImageIcon,
                },
              ].map((step) => {
                const Icon = step.icon;

                return (
                  <button
                    key={step.number}
                    type="button"
                    onClick={() => onNavigate(step.page)}
                    className="group flex w-full items-center gap-3 rounded-lg border border-[#2e2e2e] p-3 text-left transition hover:border-[#4d4d4d] hover:bg-[#242424]/50"
                  >
                    <span className="font-mono text-[10px] text-[#898989]">
                      {step.number}
                    </span>
                    <div className="flex h-8 w-8 items-center justify-center rounded-md bg-[#242424] text-[#b4b4b4]">
                      <Icon size={16} strokeWidth={1.6} />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="text-xs text-[#fafafa]">
                        {step.title}
                      </div>
                      <div className="mt-0.5 text-[10px] text-[#898989]">
                        {step.detail}
                      </div>
                    </div>
                    <ArrowRight
                      size={15}
                      className="text-[#898989] transition group-hover:translate-x-0.5 group-hover:text-[#3ecf8e]"
                    />
                  </button>
                );
              })}
            </div>
          </div>

          <div className="rounded-xl border border-[#2e2e2e] bg-[#121212] p-5">
            <div className="mb-4 flex items-center justify-between">
              <div>
                <h2 className="text-sm font-medium text-[#fafafa]">
                  Recent activity
                </h2>
                <p className="mt-1 text-[11px] text-[#898989]">
                  Activity in your current workspace.
                </p>
              </div>
              <Clock3 size={16} className="text-[#898989]" />
            </div>
            <div className="flex items-center gap-3 py-3">
              <div className="flex h-8 w-8 items-center justify-center rounded-md bg-[#242424] text-[#898989]">
                <Check size={15} />
              </div>
              <div className="flex-1">
                <div className="text-xs text-[#b4b4b4]">
                  Workspace initialized
                </div>
                <div className="mt-0.5 text-[10px] text-[#898989]">
                  Local preview environment
                </div>
              </div>
              <span className="text-[10px] text-[#898989]">Just now</span>
            </div>
          </div>
        </div>

        <div>
          <DevicePreview
            selectedKey={selectedKey}
            onSelectKey={setSelectedKey}
            isConnected={isConnected}
          />

          <div className="mt-4 rounded-xl border border-[#2e2e2e] bg-[#121212] p-4">
            <div className="mb-3 flex items-center gap-2">
              <div className="flex h-7 w-7 items-center justify-center rounded-md bg-[#242424]">
                <Zap size={14} className="text-[#3ecf8e]" />
              </div>
              <span className="text-xs font-medium text-[#fafafa]">
                Selected key
              </span>
              <span className="ml-auto font-mono text-[10px] text-[#3ecf8e]">
                KEY {selectedKey}
              </span>
            </div>
            <p className="text-[11px] leading-5 text-[#898989]">
              This is a visual preview. Key actions can be edited in Key
              Configurator.
            </p>
            <button
              type="button"
              onClick={() => onNavigate("keys")}
              className="mt-3 inline-flex items-center gap-2 text-[11px] text-[#3ecf8e] transition hover:text-[#fafafa]"
            >
              Configure this key <ArrowRight size={13} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function CpuIcon() {
  return <Settings2 size={16} className="text-[#898989]" />;
}

function PlaceholderPage({
  page,
  onNavigate,
}: {
  page: "settings";
  onNavigate: (page: PageId) => void;
}) {
  return (
    <div className="mx-auto w-full max-w-[1100px]">
      <SectionHeading
        eyebrow="WORKSPACE"
        title="Preferences"
        description="Manage local workspace and configurator preferences."
      />

      <div className="flex min-h-[390px] flex-col items-center justify-center rounded-xl border border-[#2e2e2e] bg-[#121212] px-6 py-12 text-center">
        <div className="mb-5 flex h-14 w-14 items-center justify-center rounded-xl border border-[#393939] bg-[#242424]">
          <Settings2 size={24} strokeWidth={1.4} className="text-[#3ecf8e]" />
        </div>

        <h2 className="text-base font-medium text-[#fafafa]">
          Local preferences
        </h2>

        <p className="mt-2 max-w-md text-xs leading-6 text-[#898989]">
          Application preferences and configuration import/export will be added in
          a later stage.
        </p>

        <button
          type="button"
          onClick={() => onNavigate("overview")}
          className="md-button-ghost mt-6 text-xs"
        >
          Back to overview
          <ChevronRight size={14} />
        </button>
      </div>
    </div>
  );
}

export default function MainLayout() {
  const [activePage, setActivePage] = useState<PageId>("overview");
  const [status, setStatus] = useState<ConnectionStatus>(() =>
    macroDeckSerial.getStatus()
  );
  const [deviceModel, setDeviceModel] = useState<string>(() => {
    const info = macroDeckSerial.getDeviceInfo();
    return info ? info.model || info.chip : "";
  });

  useEffect(() => {
    const offStatus = macroDeckSerial.on("status", (nextStatus) => {
      setStatus(nextStatus);
      if (nextStatus !== "connected") {
        setDeviceModel("");
      }
    });

    const offDevice = macroDeckSerial.on("deviceInfo", (info) => {
      setDeviceModel(info.model || info.chip);
    });

    return () => {
      offStatus();
      offDevice();
    };
  }, []);

  async function handleConnect() {
    if (macroDeckSerial.getStatus() === "connected") {
      setActivePage("device");
      return;
    }

    setActivePage("device");
    try {
      await macroDeckSerial.connect(2000000);
    } catch {
      // Lỗi đã được xử lý và hiển thị trong DeviceConnection
    }
  }

  return (
    <div className="flex h-screen min-h-[600px] overflow-hidden bg-[#121212]">
      <Sidebar activePage={activePage} onNavigate={setActivePage} />

      <main className="flex min-w-0 flex-1 flex-col">
        <Header activePage={activePage} onConnect={() => void handleConnect()} />

        <div className="md-scroll-area flex-1 overflow-y-auto px-5 py-7 md:px-7 lg:px-9">
          {activePage === "overview" ? (
            <OverviewPage
              onNavigate={setActivePage}
              status={status}
              deviceModel={deviceModel}
            />
          ) : activePage === "keys" ? (
            <KeyConfigurator />
          ) : activePage === "display" ? (
            <DisplayStudio />
          ) : activePage === "media" ? (
            <MediaLibrary />
          ) : activePage === "device" ? (
            <DeviceConnection />
          ) : (
            <PlaceholderPage page={activePage} onNavigate={setActivePage} />
          )}

          <footer className="mx-auto mt-10 flex max-w-[1440px] flex-wrap items-center justify-between gap-3 border-t border-[#2e2e2e] py-5">
            <span className="text-[10px] text-[#898989]">
              Macro Deck Configurator
            </span>
            <span className="font-mono text-[10px] text-[#898989]">
              LOCAL-FIRST · PREVIEW BUILD
            </span>
          </footer>
        </div>
      </main>
    </div>
  );
}