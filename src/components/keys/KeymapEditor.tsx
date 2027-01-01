"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { macroDeckSerial } from "@/lib/macroDeckSerial";

type Action = { t: string; v?: string };
type Slot = Record<string, any>;
type Keymap = { v: number; keys: Slot[]; enc: Slot };
type Info = { keys: number; cols: number; model: string; sd: boolean };

type ActionOption = {
  value: string;
  label: string;
};

type ActionType = {
  name: string;
  options?: ActionOption[];
  hint?: string;
};

// Thêm loại hành động mới: cập nhật thêm trong kmRun() của firmware.
const TYPES: Record<string, ActionType> = {
  none: {
    name: "Không làm gì",
  },

  combo: {
    name: "Phím tắt",
    hint: "ctrl+shift+s",
  },

  run: {
    name: "Mở ứng dụng / web",
    hint: "chrome, code, https://youtube.com, fb.com",
  },

  text: {
    name: "Gõ văn bản",
    hint: "Nội dung (Viết khi tắt unikey)",
  },

  media: {
    name: "Âm thanh / độ sáng",
    options: [
      { value: "volup", label: "Tăng âm lượng" },
      { value: "voldown", label: "Giảm âm lượng" },
      { value: "mute", label: "Bật / tắt tiếng" },
      { value: "briup", label: "Tăng độ sáng màn hình" },
      { value: "bridown", label: "Giảm độ sáng màn hình" },
      { value: "tftup", label: "Tăng độ sáng TFT" },
      { value: "tftdown", label: "Giảm độ sáng TFT" },
    ],
  },

  quick: {
    name: "Chuyển nhanh",
    options: [
      { value: "prev", label: "Bài trước" },
      { value: "next", label: "Bài tiếp theo" },
      { value: "play", label: "Phát / Tạm dừng nhạc hoặc video" },
      { value: "back", label: "Trang web trước" },
      { value: "forward", label: "Trang web sau" },
    ],
  },

  sys: {
    name: "Hệ thống",
    options: [
      { value: "shutdown", label: "Tắt máy" },
      { value: "restart", label: "Khởi động lại" },
      { value: "sleep", label: "Chế độ ngủ" },
      { value: "lock", label: "Khóa máy" },
      { value: "altenc", label: "Đổi mode núm xoay" },
    ],
  },
};

const field =
  "rounded-md border border-[#393939] bg-[#121212] px-2 py-1.5 text-xs text-[#fafafa]";

async function request(
  line: string,
  prefix: string,
  body?: Uint8Array
) {
  return macroDeckSerial.runExclusiveSerial(async () => {
    const wait = (p: string) =>
      macroDeckSerial.waitForLine(
        5000,
        (l) => l.startsWith(p) || l.startsWith("KM_ERR")
      );

    let reply = wait(body ? "KM_READY" : prefix);

    await macroDeckSerial.writeRaw(`${line}\n`);

    let text = await reply;

    if (body && !text.startsWith("KM_ERR")) {
      reply = wait(prefix);
      await macroDeckSerial.writeRaw(body);
      text = await reply;
    }

    if (text.startsWith("KM_ERR")) {
      throw new Error(
        text === "KM_ERR|sd"
          ? "Đã áp dụng nhưng không lưu được vào thẻ SD."
          : "Thiết bị từ chối cấu hình."
      );
    }

    return text.slice(prefix.length);
  });
}

function ActionRow({
  label,
  value,
  onChange,
}: {
  label: string;
  value?: Action;
  onChange: (a: Action) => void;
}) {
  const a = value ?? { t: "none" };
  const type = TYPES[a.t] ?? TYPES.none;

  return (
    <label className="grid grid-cols-[110px_150px_1fr] items-center gap-2 text-xs text-[#b4b4b4]">
      {label}

      <select
        className={field}
        value={a.t}
        onChange={(e) =>
          onChange({
            t: e.target.value,
            v: TYPES[e.target.value].options?.[0]?.value ?? "",
          })
        }
      >
        {Object.entries(TYPES).map(([id, x]) => (
          <option key={id} value={id}>
            {x.name}
          </option>
        ))}
      </select>

      {type.options ? (
        <select
          className={field}
          value={a.v ?? ""}
          onChange={(e) =>
            onChange({
              ...a,
              v: e.target.value,
            })
          }
        >
          {type.options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      ) : a.t !== "none" ? (
        <input
          className={field}
          value={a.v ?? ""}
          placeholder={type.hint}
          list={a.t === "combo" ? "combo-presets" : undefined}
          maxLength={200}
          onChange={(e) =>
            onChange({
              ...a,
              v: e.target.value,
            })
          }
        />
      ) : (
        <span />
      )}
    </label>
  );
}

export default function KeymapEditor() {
  const [connected, setConnected] = useState(
    macroDeckSerial.getStatus() === "connected"
  );

  const [cfgLocked, setCfgLocked] = useState(false);
  const [info, setInfo] = useState<Info | null>(null);
  const [map, setMap] = useState<Keymap | null>(null);

  const [sel, setSel] = useState(0);
  const [pressedKey, setPressedKey] = useState<number | null>(null);
  const [flashKey, setFlashKey] = useState<number | null>(null);
  const [msg, setMsg] = useState("");

  const wasConnectedRef = useRef(connected);

  const sendCfgMode = useCallback(async (enabled: boolean) => {
    try {
      await macroDeckSerial.runExclusiveSerial(async () => {
        await macroDeckSerial.writeRaw(
          `CFG_MODE|${enabled ? 1 : 0}\n`
        );
      });

      setCfgLocked(enabled);
    } catch {
      if (!enabled) {
        setCfgLocked(false);
      }
    }
  }, []);

  const load = useCallback(async () => {
    try {
      setMsg("Đang đọc cấu hình từ thiết bị…");

      await sendCfgMode(true);

      const i: Info = JSON.parse(
        await request("KM_INFO", "KMINFO|")
      );

      const m: Keymap = JSON.parse(
        await request("KM_GET", "KM|")
      );

      m.keys = Array.from(
        { length: i.keys },
        (_, n) => m.keys[n] ?? {}
      );

      setInfo(i);
      setMap(m);
      setSel(0);

      setMsg(
        i.sd
          ? ""
          : "Thiết bị chưa nhận thẻ SD, cấu hình sẽ mất khi rút điện."
      );
    } catch (e) {
      setMsg((e as Error).message);
    }
  }, [sendCfgMode]);

  useEffect(() => {
    let flashTimer: number | undefined;

    const offStatus = macroDeckSerial.on("status", (s) => {
      const isConn = s === "connected";
      const prevConn = wasConnectedRef.current;

      wasConnectedRef.current = isConn;
      setConnected(isConn);

      if (!isConn) {
        setPressedKey(null);
        setFlashKey(null);
        setCfgLocked(false);

        if (prevConn) {
          void sendCfgMode(false);
        }
      }
    });

    const offLine = macroDeckSerial.on("line", (l: string) => {
      if (l.startsWith("KMKEY|")) {
        const idx = Number(l.slice(6));

        if (!Number.isNaN(idx)) {
          setSel(idx);
          setPressedKey(idx);
          setFlashKey(idx);

          window.clearTimeout(flashTimer);

          flashTimer = window.setTimeout(
            () => setFlashKey(null),
            450
          );
        }
      } else if (l.startsWith("KMKEY_UP|")) {
        const idx = Number(l.slice(9));

        setPressedKey((cur) =>
          cur === idx ? null : cur
        );
      }
    });

    return () => {
      offStatus();
      offLine();

      window.clearTimeout(flashTimer);

      if (macroDeckSerial.getStatus() === "connected") {
        void sendCfgMode(false);
      }
    };
  }, [sendCfgMode]);

  // Gửi lại lệnh khóa phím định kỳ.
  useEffect(() => {
    if (!connected) return;

    const timer = window.setInterval(
      () => void sendCfgMode(true),
      2000
    );

    return () => window.clearInterval(timer);
  }, [connected, sendCfgMode]);

  useEffect(() => {
    if (connected) {
      void load();
    } else {
      setInfo(null);
      setMap(null);
      setCfgLocked(false);
    }
  }, [connected, load]);

  if (!connected) {
    return (
      <p className="text-sm text-[#898989]">
        Kết nối thiết bị để xem và sửa cấu hình phím.
      </p>
    );
  }

  if (!info || !map) {
    return (
      <p className="text-sm text-[#898989]">
        {msg}{" "}
        <button
          className="underline"
          onClick={() => void load()}
        >
          Đọc lại
        </button>
      </p>
    );
  }

  const isEnc = sel === info.keys;
  const slot = isEnc ? map.enc : map.keys[sel];

  const patch = (p: Slot) =>
    setMap(
      isEnc
        ? {
            ...map,
            enc: {
              ...slot,
              ...p,
            },
          }
        : {
            ...map,
            keys: map.keys.map((k, n) =>
              n === sel
                ? {
                    ...k,
                    ...p,
                  }
                : k
            ),
          }
    );

  // Nút sáng nổi bật khi bấm hoặc xoay trực tiếp trên thiết bị.
  const tile = (n: number) => {
    const isLit =
      pressedKey === n || flashKey === n;

    if (isLit) {
      return "h-20 rounded-lg border-2 border-[#3ecf8e] bg-[#3ecf8e]/30 p-2 text-xs font-semibold text-white shadow-[0_0_20px_rgba(62,207,142,0.55)] ring-2 ring-[#3ecf8e]/60 scale-[0.96] transition-all duration-100";
    }

    if (sel === n) {
      return "h-20 rounded-lg border border-[#3ecf8e] bg-[#3ecf8e]/10 p-2 text-xs text-[#fafafa] transition-all duration-150";
    }

    return "h-20 rounded-lg border border-[#393939] bg-[#242424] p-2 text-xs text-[#fafafa] hover:border-[#4d4d4d] transition-all duration-150";
  };

  const number = (
    label: string,
    key: string,
    fallback: number,
    min: number
  ) => (
    <label className="flex items-center gap-2 text-xs text-[#b4b4b4]">
      {label}

      <input
        type="number"
        min={min}
        step={100}
        className={`${field} w-24`}
        value={slot[key] ?? fallback}
        onChange={(e) =>
          patch({
            [key]: Number(e.target.value),
          })
        }
      />
    </label>
  );

  async function save() {
    const bytes = new TextEncoder().encode(
      JSON.stringify(map)
    );

    if (bytes.length > 6144) {
      return setMsg(
        "Cấu hình quá dài, hãy rút ngắn văn bản."
      );
    }

    try {
      setMsg("Đang lưu…");

      await request(
        `KM_PUT|${bytes.length}`,
        "KM_OK",
        bytes
      );

      await sendCfgMode(true);

      setMsg("Đã lưu vào thiết bị.");
    } catch (e) {
      setMsg((e as Error).message);
    }
  }

  return (
    <div className="max-w-3xl space-y-5">
      <div className="space-y-1">
        <p className="text-xs text-[#898989]">
          {info.model}, {info.keys} phím và 1 núm xoay
        </p>

        <p className="text-xs text-[#3ecf8e]">
          {cfgLocked
            ? "Chức năng phím vật lý đang khóa tới khi ngắt kết nối COM — bấm phím hoặc xoay núm để làm sáng và chọn nhanh nút."
            : "Chưa khóa phím vật lý — bấm Đọc lại để bật khóa."}
        </p>
      </div>

      <div
        className="grid gap-3"
        style={{
          gridTemplateColumns: `repeat(${info.cols}, 7rem)`,
        }}
      >
        {map.keys.map((k, n) => (
          <button
            key={n}
            type="button"
            className={tile(n)}
            onClick={() => setSel(n)}
          >
            K{n + 1}
            <br />
            {k.label || "Trống"}
          </button>
        ))}

        <button
          type="button"
          className={`${tile(info.keys)} rounded-full`}
          onClick={() => setSel(info.keys)}
        >
          Núm xoay
        </button>
      </div>

      <div className="space-y-3 border-t border-[#2e2e2e] pt-4">
        {!isEnc && (
          <input
            className={field}
            placeholder="Tên phím"
            maxLength={20}
            value={slot.label ?? ""}
            onChange={(e) =>
              patch({
                label: e.target.value,
              })
            }
          />
        )}

        {isEnc && (
          <>
            <ActionRow
              label="Xoay phải"
              value={slot.cw}
              onChange={(cw) => patch({ cw })}
            />

            <ActionRow
              label="Xoay trái"
              value={slot.ccw}
              onChange={(ccw) => patch({ ccw })}
            />

            <ActionRow
              label="Xoay phải (mode 2)"
              value={slot.altCw}
              onChange={(altCw) => patch({ altCw })}
            />

            <ActionRow
              label="Xoay trái (mode 2)"
              value={slot.altCcw}
              onChange={(altCcw) => patch({ altCcw })}
            />
          </>
        )}

        <ActionRow
          label="Nhấn 1 lần"
          value={slot.tap}
          onChange={(tap) => patch({ tap })}
        />

        <ActionRow
          label="Nhấn 2 lần"
          value={slot.double}
          onChange={(a) => patch({ double: a })}
        />

        <ActionRow
          label="Nhấn 3 lần"
          value={slot.triple}
          onChange={(a) => patch({ triple: a })}
        />

        <ActionRow
          label="Ấn giữ"
          value={slot.hold}
          onChange={(hold) => patch({ hold })}
        />

        <datalist id="combo-presets">
          <option value="win+shift+s">
            Chụp một vùng màn hình
          </option>

          <option value="ctrl+tab">
            Sang tab kế tiếp
          </option>

          <option value="ctrl+shift+tab">
            Về tab trước
          </option>

          <option value="alt+tab">
            Đổi cửa sổ
          </option>
        </datalist>

        <div className="flex flex-wrap gap-5">
          {number(
            "Giữ bao lâu (ms)",
            "holdMs",
            2000,
            300
          )}

          {number(
            "Chờ lần bấm tiếp (ms)",
            "gapMs",
            350,
            150
          )}

          {number(
            "Chống spam (ms)",
            "cd",
            ["run", "sys", "text"].includes(
              slot.tap?.t ?? slot.hold?.t
            )
              ? 1500
              : 0,
            0
          )}
        </div>
      </div>

      <div className="flex items-center gap-3">
        <button
          type="button"
          className="md-button-primary text-xs"
          onClick={() => void save()}
        >
          Lưu vào thiết bị
        </button>

        <button
          type="button"
          className="md-button-ghost text-xs"
          onClick={() => void load()}
        >
          Đọc lại
        </button>

        <span
          role="status"
          className="text-xs text-[#b4b4b4]"
        >
          {msg}
        </span>
      </div>
    </div>
  );
}