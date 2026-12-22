import argparse
import json
import os
import signal
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 47890
DEFAULT_LEASE_SEC = 30.0
HEARTBEAT_TIMEOUT_SEC = 25.0


class AgentSupervisor:
    def __init__(self, agent_script: Path, config_path: Path, python_exe: str) -> None:
        self.agent_script = agent_script
        self.config_path = config_path
        self.python_exe = python_exe

        self.lock = threading.Lock()
        self.proc: subprocess.Popen[bytes] | None = None
        self.paused = False
        self.pause_until = 0.0
        self.last_ping_mono = 0.0
        self.stop_event = threading.Event()
        self.last_error: str | None = None
        self.restart_count = 0

    def _is_alive_locked(self) -> bool:
        return self.proc is not None and self.proc.poll() is None

    def _spawn_locked(self) -> None:
        if self._is_alive_locked():
            return
        cmd = [self.python_exe, "-u", str(self.agent_script)]
        if self.config_path.exists():
            cmd.extend(["--config", str(self.config_path)])

        creation_flags = 0
        if os.name == "nt":
            creation_flags = subprocess.CREATE_NEW_PROCESS_GROUP

        self.proc = subprocess.Popen(
            cmd,
            cwd=str(self.agent_script.parent),
            creationflags=creation_flags,
        )
        self.restart_count += 1
        self.last_error = None
        print(f"[helper] spawned agent.py PID={self.proc.pid}", flush=True)

    def _kill_locked(self) -> None:
        proc = self.proc
        self.proc = None
        if proc is None or proc.poll() is not None:
            return

        pid = proc.pid
        print(f"[helper] stopping agent.py PID={pid}", flush=True)
        try:
            if os.name == "nt":
                subprocess.run(
                    ["taskkill", "/PID", str(pid), "/T", "/F"],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    check=False,
                )
            else:
                proc.terminate()
                proc.wait(timeout=3)
        except Exception as exc:
            self.last_error = str(exc)
            try:
                proc.kill()
            except Exception:
                pass

    def status(self) -> dict[str, object]:
        with self.lock:
            now = time.monotonic()
            remaining = max(0.0, self.pause_until - now) if self.paused else 0.0
            ping_age = (
                round(now - self.last_ping_mono, 1)
                if self.paused and self.last_ping_mono > 0
                else None
            )
            alive = self._is_alive_locked()
            return {
                "ok": True,
                "running": alive,
                "paused": self.paused,
                "agentPid": self.proc.pid if alive and self.proc else None,
                "leaseRemainingSec": round(remaining, 1),
                "heartbeatAgeSec": ping_age,
                "restartCount": self.restart_count,
                "lastError": self.last_error,
            }

    def pause(self, lease_seconds: float) -> dict[str, object]:
        lease = max(5.0, min(90.0, float(lease_seconds or DEFAULT_LEASE_SEC)))
        now = time.monotonic()
        with self.lock:
            self.paused = True
            self.last_ping_mono = now
            self.pause_until = now + lease
            self._kill_locked()
        time.sleep(0.45)
        return {"ok": True, "paused": True, "leaseSeconds": lease}

    def ping(self, lease_seconds: float) -> dict[str, object]:
        lease = max(10.0, min(90.0, float(lease_seconds or DEFAULT_LEASE_SEC)))
        now = time.monotonic()
        with self.lock:
            if self.paused:
                self.last_ping_mono = now
                self.pause_until = max(self.pause_until, now + lease)
            return {"ok": True, "paused": self.paused}

    def resume(self) -> dict[str, object]:
        with self.lock:
            self.paused = False
            self.pause_until = 0.0
            self.last_ping_mono = 0.0
            self._spawn_locked()
        return {"ok": True, "paused": False, "running": True}

    def watchdog_loop(self) -> None:
        while not self.stop_event.is_set():
            try:
                with self.lock:
                    now = time.monotonic()
                    stale_web = (
                        self.paused
                        and self.last_ping_mono > 0
                        and (now - self.last_ping_mono) >= HEARTBEAT_TIMEOUT_SEC
                    )
                    if self.paused and (now >= self.pause_until or stale_web):
                        reason = "heartbeat timeout" if stale_web else "lease expired"
                        print(f"[helper] {reason} -> resuming agent.py", flush=True)
                        self.paused = False
                        self.pause_until = 0.0
                        self.last_ping_mono = 0.0

                    if self.paused:
                        if self._is_alive_locked():
                            self._kill_locked()
                    else:
                        if not self._is_alive_locked():
                            self._spawn_locked()
            except Exception as exc:
                self.last_error = str(exc)
                print(f"[helper] watchdog error: {exc}", file=sys.stderr, flush=True)

            self.stop_event.wait(1.0)

    def shutdown(self) -> None:
        self.stop_event.set()
        with self.lock:
            self._kill_locked()

    def get_config(self) -> dict[str, object]:
        with self.lock:
            current: dict[str, object] = {}
            if self.config_path.exists():
                try:
                    loaded = json.loads(self.config_path.read_text(encoding="utf-8"))
                    if isinstance(loaded, dict):
                        current = loaded
                except Exception:
                    current = {}
            out = dict(current)
            out["ok"] = True
            out["configPath"] = str(self.config_path)
            return out

    def update_config(self, patch: dict[str, object]) -> dict[str, object]:
        with self.lock:
            current: dict[str, object] = {}
            if self.config_path.exists():
                try:
                    loaded = json.loads(self.config_path.read_text(encoding="utf-8"))
                    if isinstance(loaded, dict):
                        current = loaded
                except Exception:
                    current = {}

            if "port" in patch:
                raw_port = patch["port"]
                if raw_port is None:
                    current["port"] = None
                else:
                    cleaned = str(raw_port).strip().upper()
                    current["port"] = cleaned if cleaned else None

            for key in ("display", "weather", "keys"):
                if isinstance(patch.get(key), dict):
                    existing = current.get(key)
                    merged = dict(existing) if isinstance(existing, dict) else {}
                    merged.update(patch[key])  # type: ignore[arg-type]
                    current[key] = merged

            if "baudrate" in patch and isinstance(patch["baudrate"], int):
                current["baudrate"] = patch["baudrate"]

            self.config_path.parent.mkdir(parents=True, exist_ok=True)
            tmp_path = self.config_path.with_suffix(".json.tmp")
            tmp_path.write_text(
                json.dumps(current, indent=2, ensure_ascii=False),
                encoding="utf-8",
            )
            os.replace(tmp_path, self.config_path)
            print(f"[helper] updated {self.config_path} (port={current.get('port')})", flush=True)
            return {
                "ok": True,
                "configPath": str(self.config_path),
                "port": current.get("port"),
            }


def make_handler(supervisor: AgentSupervisor):
    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, format: str, *args) -> None:
            return

        def _send_json(self, code: int, payload: dict[str, object]) -> None:
            body = json.dumps(payload).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.end_headers()
            self.wfile.write(body)

        def _read_json(self) -> dict[str, object]:
            length = int(self.headers.get("Content-Length", "0") or "0")
            if length <= 0:
                return {}
            raw = self.rfile.read(length)
            try:
                parsed = json.loads(raw.decode("utf-8"))
                return parsed if isinstance(parsed, dict) else {}
            except Exception:
                return {}

        def do_OPTIONS(self) -> None:
            self._send_json(200, {"ok": True})

        def do_GET(self) -> None:
            route = self.path.split("?", 1)[0]
            if route == "/status":
                self._send_json(200, supervisor.status())
                return
            if route == "/config":
                self._send_json(200, supervisor.get_config())
                return
            self._send_json(404, {"ok": False, "error": "Not found"})

        def do_POST(self) -> None:
            path = self.path.split("?", 1)[0]
            data = self._read_json()

            if path == "/agent/pause":
                lease = float(data.get("leaseSeconds", DEFAULT_LEASE_SEC) or DEFAULT_LEASE_SEC)
                self._send_json(200, supervisor.pause(lease))
            elif path == "/agent/ping":
                lease = float(data.get("leaseSeconds", DEFAULT_LEASE_SEC) or DEFAULT_LEASE_SEC)
                self._send_json(200, supervisor.ping(lease))
            elif path in ("/agent/resume", "/agent/release"):
                self._send_json(200, supervisor.resume())
            elif path == "/config":
                self._send_json(200, supervisor.update_config(data))
            else:
                self._send_json(404, {"ok": False, "error": "Not found"})

    return Handler


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", default=DEFAULT_HOST)
    parser.add_argument("--port", type=int, default=DEFAULT_PORT)
    parser.add_argument("--agent", default=str(Path(__file__).with_name("agent.py")))
    parser.add_argument("--config", default=str(Path(__file__).with_name("config.json")))
    args = parser.parse_args()

    agent_script = Path(args.agent).resolve()
    config_path = Path(args.config).resolve()
    python_exe = sys.executable

    supervisor = AgentSupervisor(agent_script, config_path, python_exe)

    try:
        server = ThreadingHTTPServer((args.host, args.port), make_handler(supervisor))
    except OSError as exc:
        print(f"[helper] khong bind duoc {args.host}:{args.port}: {exc}", file=sys.stderr, flush=True)
        return 1

    server.daemon_threads = True
    watchdog = threading.Thread(target=supervisor.watchdog_loop, daemon=True)
    watchdog.start()

    def _on_signal(_signum, _frame) -> None:
        supervisor.shutdown()
        threading.Thread(target=server.shutdown, daemon=True).start()

    signal.signal(signal.SIGINT, _on_signal)
    if hasattr(signal, "SIGTERM"):
        signal.signal(signal.SIGTERM, _on_signal)

    print(f"[helper] listening on http://{args.host}:{args.port}", flush=True)
    try:
        server.serve_forever()
    finally:
        supervisor.shutdown()
        server.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())