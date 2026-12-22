import argparse
import datetime as dt
import json
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

import requests
import serial

try:
    from pynput.keyboard import Controller, Key
    KEYBOARD = Controller()
except Exception:
    KEYBOARD = None

WEEKDAYS = [
    "SUNDAY", "MONDAY", "TUESDAY", "WEDNESDAY",
    "THURSDAY", "FRIDAY", "SATURDAY",
]

WEATHER_CODES = {
    0: "CLEAR", 1: "MAINLY_CLEAR", 2: "PARTLY_CLOUDY", 3: "OVERCAST",
    45: "FOG", 48: "FOG", 51: "DRIZZLE", 53: "DRIZZLE", 55: "DRIZZLE",
    61: "RAIN", 63: "RAIN", 65: "HEAVY_RAIN", 71: "SNOW",
    80: "SHOWERS", 95: "THUNDER",
}

SPECIAL_KEYS = {
    "ctrl": Key.ctrl if KEYBOARD else None,
    "shift": Key.shift if KEYBOARD else None,
    "alt": Key.alt if KEYBOARD else None,
    "win": Key.cmd if KEYBOARD else None,
    "enter": Key.enter if KEYBOARD else None,
    "space": Key.space if KEYBOARD else None,
    "tab": Key.tab if KEYBOARD else None,
    "esc": Key.esc if KEYBOARD else None,
}


def load_config(path: Path, fallback: dict[str, Any]) -> dict[str, Any]:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else fallback
    except Exception:
        return fallback


def normalize_port(raw: Any) -> str | None:
    if not isinstance(raw, str):
        return None
    cleaned = raw.strip().upper()
    return cleaned if cleaned else None


def format_time(now: dt.datetime, fmt: str, show_seconds: bool) -> str:
    if fmt == "12h":
        suffix = "AM" if now.hour < 12 else "PM"
        h12 = now.hour % 12 or 12
        if show_seconds:
            return f"{h12:02d}:{now.minute:02d}:{now.second:02d} {suffix}"
        return f"{h12:02d}:{now.minute:02d} {suffix}"
    return now.strftime("%H:%M:%S" if show_seconds else "%H:%M")


def format_date(now: dt.datetime, fmt: str) -> str:
    if fmt == "MM/DD/YYYY":
        return now.strftime("%m/%d/%Y")
    if fmt == "YYYY-MM-DD":
        return now.strftime("%Y-%m-%d")
    return now.strftime("%d/%m/%Y")


def build_time_cmd(now: dt.datetime, cfg: dict[str, Any]) -> str:
    disp = cfg.get("display") or {}
    layout = str(disp.get("layout", "dashboard")).replace("|", " ")
    show_clock = 1 if disp.get("showClock", True) else 0
    show_seconds = 1 if disp.get("showSeconds", False) else 0
    wifi = 1 if disp.get("showWifi", True) else 0
    battery = 1 if disp.get("showBattery", True) else 0

    t_str = format_time(now, str(disp.get("clockFormat", "24h")), bool(show_seconds))
    d_str = format_date(now, str(disp.get("dateFormat", "DD/MM/YYYY")))
    wd_str = WEEKDAYS[(now.weekday() + 1) % 7]
    return (
        f"TIME|{t_str}|{d_str}|{wd_str}|{layout}|"
        f"{show_clock}|{show_seconds}|{wifi}|{battery}"
    )


def fetch_weather(lat: float, lon: float) -> tuple[str, str, str] | None:
    r = requests.get(
        "https://api.open-meteo.com/v1/forecast",
        params={
            "latitude": lat,
            "longitude": lon,
            "current": "temperature_2m,relative_humidity_2m,weather_code",
            "timezone": "auto",
        },
        timeout=10,
    )
    r.raise_for_status()
    cur = r.json().get("current") or {}
    if "temperature_2m" not in cur or "relative_humidity_2m" not in cur:
        return None
    temp = round(float(cur["temperature_2m"]))
    hum = round(float(cur["relative_humidity_2m"]))
    code = int(cur.get("weather_code", 0))
    return str(temp), str(hum), WEATHER_CODES.get(code, f"CODE_{code}")


def send_line(ser: serial.Serial, line: str) -> None:
    ser.write((line.strip() + "\n").encode("utf-8"))
    ser.flush()


def run_hotkey(keys: list[str]) -> None:
    if not KEYBOARD or not keys:
        return
    pressed = []
    try:
        for k in keys:
            kl = k.lower()
            obj = SPECIAL_KEYS.get(kl, kl)
            KEYBOARD.press(obj)
            pressed.append(obj)
    finally:
        for obj in reversed(pressed):
            try:
                KEYBOARD.release(obj)
            except Exception:
                pass


def handle_key_event(line: str, cfg: dict[str, Any], ser: serial.Serial) -> None:
    parts = line.split("|")
    if len(parts) < 3:
        return
    _, key_id, event = parts[0], parts[1].strip(), parts[2].strip()
    if event != "DOWN":
        return
    key_cfg = (cfg.get("keys") or {}).get(key_id)
    if not isinstance(key_cfg, dict):
        return

    action = key_cfg.get("action")
    if action == "hotkey":
        run_hotkey([str(x) for x in key_cfg.get("keys", [])])
    elif action == "device_cmd":
        cmd = str(key_cfg.get("command", "")).strip()
        if cmd:
            send_line(ser, cmd)
    elif action == "launch":
        path = key_cfg.get("path")
        if path:
            subprocess.Popen([str(path), *[str(a) for a in key_cfg.get("args", [])]])


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--config", default=str(Path(__file__).with_name("config.json")))
    parser.add_argument("--port", default=None)
    args = parser.parse_args()

    cfg_path = Path(args.config)
    cfg = load_config(cfg_path, {"baudrate": 2000000})
    cache_path = cfg_path.parent / "weather_cache.json"

    weather_data = None
    if cache_path.exists():
        try:
            d = json.loads(cache_path.read_text(encoding="utf-8"))
            weather_data = (str(d["temp"]), str(d["humidity"]), str(d["condition"]))
        except Exception:
            weather_data = None

    next_weather_fetch = 0.0
    force_weather_send = weather_data is not None
    last_missing_port: str | None = None

    while True:
        cfg = load_config(cfg_path, cfg)
        port = normalize_port(args.port) or normalize_port(cfg.get("port"))
        baud = int(cfg.get("baudrate", 2000000))

        if not port:
            if last_missing_port != "<NONE>":
                print(
                    "[agent] chua cau hinh cong COM trong config.json, cho 3s...",
                    file=sys.stderr,
                    flush=True,
                )
                last_missing_port = "<NONE>"
            time.sleep(3)
            continue

        last_missing_port = None

        try:
            with serial.Serial(
                port=port,
                baudrate=baud,
                timeout=0.1,
                write_timeout=2,
            ) as ser:
                print(f"[agent] ket noi {port} @ {baud}", flush=True)
                time.sleep(1.8)
                ser.reset_input_buffer()
                send_line(ser, "HELLO")
                send_line(ser, build_time_cmd(dt.datetime.now(), cfg))
                if weather_data:
                    force_weather_send = True

                last_tick = time.monotonic()
                last_req_time_sync = 0.0
                while True:
                    now_mono = time.monotonic()
                    w_cfg = cfg.get("weather") or {}

                    if w_cfg.get("enabled", True) and now_mono >= next_weather_fetch:
                        refresh_sec = max(60, int(w_cfg.get("refreshMinutes", 15)) * 60)
                        try:
                            fetched = fetch_weather(
                                float(w_cfg.get("latitude", 10.8231)),
                                float(w_cfg.get("longitude", 106.6297)),
                            )
                            if fetched:
                                weather_data = fetched
                                cache_path.write_text(
                                    json.dumps({
                                        "temp": fetched[0],
                                        "humidity": fetched[1],
                                        "condition": fetched[2],
                                        "updatedAt": dt.datetime.now().isoformat(),
                                    }),
                                    encoding="utf-8",
                                )
                                force_weather_send = True
                                next_weather_fetch = now_mono + refresh_sec
                            else:
                                next_weather_fetch = now_mono + 60
                        except Exception as exc:
                            print(f"[agent] loi weather: {exc}", file=sys.stderr, flush=True)
                            next_weather_fetch = now_mono + 60

                    if now_mono - last_tick >= 1.0:
                        last_tick = now_mono
                        cfg = load_config(cfg_path, cfg)
                        send_line(ser, build_time_cmd(dt.datetime.now(), cfg))
                        if force_weather_send and weather_data:
                            send_line(
                                ser,
                                f"WEATHER|{weather_data[0]}|{weather_data[1]}|{weather_data[2]}",
                            )
                            force_weather_send = False

                    while ser.in_waiting:
                        line = ser.readline().decode("utf-8", errors="replace").strip()
                        if line == "REQ_TIME":
                            now_req = time.monotonic()
                            if now_req - last_req_time_sync >= 1.5:
                                last_req_time_sync = now_req
                                cfg = load_config(cfg_path, cfg)
                                send_line(ser, build_time_cmd(dt.datetime.now(), cfg))
                        elif line.startswith("KEY|"):
                            handle_key_event(line, cfg, ser)
                        elif line:
                            print(f"[esp32] {line}", flush=True)

                    time.sleep(0.05)
        except KeyboardInterrupt:
            return 0
        except Exception as exc:
            print(f"[agent] loi serial ({port}): {exc}", file=sys.stderr, flush=True)
            time.sleep(3)


if __name__ == "__main__":
    sys.exit(main())