"use client";

import { useEffect, useState } from "react";
import {
  Blocks,
  ChevronDown,
  CircleHelp,
  Command,
  Cpu,
  Image,
  LayoutDashboard,
  Monitor,
  Settings2,
  SlidersHorizontal,
  Usb,
} from "lucide-react";
import {
  macroDeckSerial,
  type ConnectionStatus,
} from "@/lib/macroDeckSerial";

export type PageId =
  | "overview"
  | "display"
  | "keys"
  | "media"
  | "device"
  | "settings";

type SidebarProps = {
  activePage: PageId;
  onNavigate: (page: PageId) => void;
};

const navigation = [
  {
    label: "WORKSPACE",
    items: [
      {
        id: "overview" as PageId,
        label: "Overview",
        icon: LayoutDashboard,
      },
      {
        id: "display" as PageId,
        label: "Display Studio",
        icon: Monitor,
      },
      {
        id: "keys" as PageId,
        label: "Key Configurator",
        icon: SlidersHorizontal,
      },
      {
        id: "media" as PageId,
        label: "Media Library",
        icon: Image,
      },
    ],
  },
  {
    label: "HARDWARE",
    items: [
      {
        id: "device" as PageId,
        label: "Device Connection",
        icon: Usb,
      },
      {
        id: "settings" as PageId,
        label: "Preferences",
        icon: Settings2,
      },
    ],
  },
];

export default function Sidebar({
  activePage,
  onNavigate,
}: SidebarProps) {
  const [status, setStatus] = useState<ConnectionStatus>(() =>
    macroDeckSerial.getStatus()
  );
  const [deviceLabel, setDeviceLabel] = useState<string>(() => {
    const info = macroDeckSerial.getDeviceInfo();
    return info ? info.model || info.chip : "";
  });

  useEffect(() => {
    setStatus(macroDeckSerial.getStatus());
    const currentInfo = macroDeckSerial.getDeviceInfo();
    setDeviceLabel(currentInfo ? currentInfo.model || currentInfo.chip : "");

    const offStatus = macroDeckSerial.on("status", (nextStatus) => {
      setStatus(nextStatus);
      if (nextStatus !== "connected") {
        setDeviceLabel("");
      }
    });

    const offDevice = macroDeckSerial.on("deviceInfo", (info) => {
      setDeviceLabel(info.model || info.chip);
    });

    return () => {
      offStatus();
      offDevice();
    };
  }, []);

  const isConnected = status === "connected";
  const statusText =
    status === "connecting"
      ? "Connecting..."
      : isConnected
        ? deviceLabel || "ESP32-S3 connected"
        : "No device connected";

  return (
    <aside className="flex h-screen w-[248px] shrink-0 flex-col border-r border-[#2e2e2e] bg-[#121212]">
      <div className="flex h-16 items-center gap-3 border-b border-[#2e2e2e] px-5">
        <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-[#3ecf8e]/25 bg-[#3ecf8e]/10">
          <Command size={17} strokeWidth={1.7} className="text-[#3ecf8e]" />
        </div>

        <div className="min-w-0 flex-1">
          <div className="text-[14px] font-medium tracking-tight text-[#fafafa]">
            Macro Deck
          </div>
          <div className="text-[10px] tracking-[0.12em] text-[#898989]">
            CONFIGURATOR
          </div>
        </div>

        <button
          type="button"
          aria-label="Workspace menu"
          className="rounded-md p-1.5 text-[#898989] transition hover:bg-[#242424] hover:text-[#fafafa]"
        >
          <ChevronDown size={15} />
        </button>
      </div>

      <div className="px-4 pt-5">
        <div className="mb-2 px-2 text-[10px] font-medium tracking-[0.14em] text-[#898989]">
          PROJECT
        </div>

        <button
          type="button"
          className="flex w-full items-center gap-3 rounded-lg border border-[#2e2e2e] bg-[#242424]/60 px-3 py-3 text-left transition hover:border-[#4d4d4d]"
        >
          <div className="flex h-8 w-8 items-center justify-center rounded-md bg-[#2e2e2e] text-[#b4b4b4]">
            <Blocks size={16} strokeWidth={1.6} />
          </div>

          <div className="min-w-0 flex-1">
            <div className="truncate text-xs font-medium text-[#fafafa]">
              My Macro Deck
            </div>
            <div className="mt-0.5 text-[10px] text-[#898989]">
              Local project
            </div>
          </div>

          <ChevronDown size={14} className="text-[#898989]" />
        </button>
      </div>

      <nav className="md-scroll-area flex-1 overflow-y-auto px-4 pt-7">
        {navigation.map((group) => (
          <div key={group.label} className="mb-7">
            <div className="mb-2 px-2 text-[10px] font-medium tracking-[0.14em] text-[#898989]">
              {group.label}
            </div>

            <div className="space-y-1">
              {group.items.map((item) => {
                const Icon = item.icon;
                const active = activePage === item.id;

                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onNavigate(item.id)}
                    className={`md-nav-item ${
                      active ? "active" : ""
                    }`}
                  >
                    <Icon size={17} strokeWidth={1.6} />
                    <span className="text-[12px]">{item.label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </nav>

      <div className="border-t border-[#2e2e2e] p-4">
        <button
          type="button"
          onClick={() => onNavigate("device")}
          className="mb-3 flex w-full items-center gap-2 rounded-lg bg-[#242424]/60 px-3 py-2.5 text-left transition hover:bg-[#242424]"
        >
          <span
            className={`h-2 w-2 shrink-0 rounded-full ${
              isConnected
                ? "bg-[#3ecf8e]"
                : status === "error"
                  ? "bg-red-400"
                  : "bg-[#898989]"
            }`}
          />
          <span
            className={`flex-1 truncate text-[11px] ${
              isConnected ? "text-[#3ecf8e]" : "text-[#b4b4b4]"
            }`}
          >
            {statusText}
          </span>
          <Cpu
            size={14}
            className={isConnected ? "text-[#3ecf8e]" : "text-[#898989]"}
          />
        </button>

        <button
          type="button"
          className="md-nav-item"
          onClick={() =>
            window.open(
              "https://developer.mozilla.org/en-US/docs/Web/API/Web_Serial_API",
              "_blank",
              "noopener,noreferrer"
            )
          }
        >
          <CircleHelp size={16} strokeWidth={1.6} />
          <span className="text-[12px]">Documentation</span>
        </button>
      </div>
    </aside>
  );
}