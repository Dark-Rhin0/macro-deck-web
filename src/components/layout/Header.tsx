"use client";

import { useEffect, useState } from "react";
import {
  Bell,
  ChevronRight,
  CircleHelp,
  Command,
  Search,
  Usb,
} from "lucide-react";
import {
  macroDeckSerial,
  type ConnectionStatus,
} from "@/lib/macroDeckSerial";
import type { PageId } from "./Sidebar";

type HeaderProps = {
  activePage: PageId;
  onConnect: () => void;
};

const pageTitles: Record<PageId, string> = {
  overview: "Overview",
  display: "Display Studio",
  keys: "Key Configurator",
  media: "Media Library",
  device: "Device Connection",
  settings: "Preferences",
};

export default function Header({
  activePage,
  onConnect,
}: HeaderProps) {
  const [status, setStatus] = useState<ConnectionStatus>(() =>
    macroDeckSerial.getStatus()
  );

  useEffect(() => {
    setStatus(macroDeckSerial.getStatus());

    const offStatus = macroDeckSerial.on("status", (nextStatus) => {
      setStatus(nextStatus);
    });

    return () => {
      offStatus();
    };
  }, []);

  const isConnected = status === "connected";
  const isConnecting = status === "connecting";

  return (
    <header className="flex h-16 shrink-0 items-center justify-between border-b border-[#2e2e2e] bg-[#121212] px-7">
      <div className="flex items-center gap-2">
        <span className="text-xs text-[#898989]">Workspace</span>
        <ChevronRight size={14} className="text-[#4d4d4d]" />
        <span className="text-xs font-medium text-[#fafafa]">
          {pageTitles[activePage]}
        </span>
      </div>

      <div className="flex items-center gap-3">
        <button
          type="button"
          className="hidden h-9 w-60 items-center gap-2 rounded-full border border-[#393939] bg-[#121212] px-3 text-left text-[#898989] transition hover:border-[#4d4d4d] sm:flex"
          onClick={() => {
            window.dispatchEvent(new Event("macrodeck:focus-search"));
          }}
        >
          <Search size={14} />
          <span className="flex-1 text-[11px]">Search settings...</span>
          <span className="md-kbd">⌘ K</span>
        </button>

        <button
          type="button"
          aria-label="Help"
          onClick={() =>
            window.open(
              "https://developer.mozilla.org/en-US/docs/Web/API/Serial",
              "_blank",
              "noopener,noreferrer"
            )
          }
          className="flex h-9 w-9 items-center justify-center rounded-full text-[#898989] transition hover:bg-[#242424] hover:text-[#fafafa]"
        >
          <CircleHelp size={17} strokeWidth={1.6} />
        </button>

        <button
          type="button"
          aria-label="Notifications"
          className="flex h-9 w-9 items-center justify-center rounded-full text-[#898989] transition hover:bg-[#242424] hover:text-[#fafafa]"
        >
          <Bell size={17} strokeWidth={1.6} />
        </button>

        <div className="mx-1 h-6 w-px bg-[#2e2e2e]" />

        <button
          type="button"
          onClick={onConnect}
          disabled={isConnecting}
          className={`text-[11px] ${
            isConnected
              ? "md-button-ghost border border-[#3ecf8e]/50 text-[#3ecf8e]"
              : "md-button-primary"
          }`}
        >
          <Usb size={14} />
          {isConnecting
            ? "Connecting..."
            : isConnected
              ? "Connected"
              : "Connect device"}
        </button>

        <div className="hidden h-8 w-8 items-center justify-center rounded-full border border-[#393939] bg-[#242424] sm:flex">
          <Command size={15} className="text-[#b4b4b4]" />
        </div>
      </div>
    </header>
  );
}