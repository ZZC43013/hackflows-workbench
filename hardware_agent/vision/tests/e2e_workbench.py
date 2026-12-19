"""Offline E2E for the integrated workbench Cloud Vision panel.

    python -m vision.tests.e2e_workbench

Starts a local fake OpenAI-compatible upstream and points the embedded
MiniCPM-V backend at it via MODELBEST_BASE_URL / MODELBEST_API_KEY (no real API
cost and no account dependency).  The browser drives the workbench page at
http://127.0.0.1:8765/.

The test uses a deterministic canvas-backed camera to verify camera ingress,
monitoring, alerts, overlay drawing, alert details, question analysis,
history/pinning, live-video clip analysis, and resource cleanup.
"""
from __future__ import annotations

import json
import os
import socket
import subprocess
import sys
import threading
import time
import traceback
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from vision.tests.e2e_common import ART, build_init_script  # noqa: E402

try:
    from playwright.sync_api import sync_playwright
except ImportError as exc:  # pragma: no cover
    print("Playwright is not installed. Install it with: pip install playwright")
    raise SystemExit(2) from exc

WORKBENCH_URL = "http://127.0.0.1:8765"

FAKE_CONTENT = json.dumps(
    {
        "type": "analysis",
        "summary": "模拟监控：发现一处测试异常（mock upstream）",
        "observations": ["模拟观察：画面中有测试异常区域"],
        "findings": [
            {
                "id": "finding_001",
                "title": "模拟测试异常",
                "detail": "这是集成 E2E 测试使用的模拟异常。",
                "severity": "high",
                "confidence": 0.91,
                "bbox": {"x": 200, "y": 200, "width": 300, "height": 300},
                "evidence": "模拟证据",
                "recommendation": "模拟建议：检查该区域",
            }
        ],
        "limitations": ["模拟数据，仅用于前端集成测试"],
    },
    ensure_ascii=False,
)


class FakeHandler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        return

    def _send_json(self, status: int, payload: dict):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(length) if length else b""
        self.server.requests.append({"path": self.path, "bytes": len(raw)})
        if self.path.startswith("/v1/chat/completions"):
            self._send_json(
                200,
                {
                    "id": "chatcmpl-fake",
                    "choices": [
                        {
                            "index": 0,
                            "message": {"role": "assistant", "content": FAKE_CONTENT},
                            "finish_reason": "stop",
                        }
                    ],
                    "usage": {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15},
                },
            )
        else:
            self._send_json(404, {"error": {"message": "not found"}})


def port_in_use(port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.settimeout(0.4)
        return sock.connect_ex(("127.0.0.1", port)) == 0


def wait_http(url: str, timeout: float = 30.0) -> bool:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=1.0) as response:
                if response.status == 200:
                    return True
        except Exception:
            pass
        time.sleep(0.25)
    return False


def main() -> int:
    if port_in_use(8765) or port_in_use(8770):
        print("FAIL: ports 8765/8770 are already in use; stop the running workbench first.")
        return 2
    fake = ThreadingHTTPServer(("127.0.0.1", 0), FakeHandler)
    fake.requests = []
    fake_port = fake.server_address[1]
    fake_thread = threading.Thread(target=fake.serve_forever, daemon=True)
    fake_thread.start()

    env = os.environ.copy()
    env["MODELBEST_BASE_URL"] = f"http://127.0.0.1:{fake_port}/v1"
    env["MODELBEST_API_KEY"] = "test-key"
    env["PYTHONIOENCODING"] = "utf-8"
    ART.mkdir(parents=True, exist_ok=True)
    log_path = ART / "e2e_workbench_server.log"
    log_file = open(log_path, "wb")
    server = subprocess.Popen(
        [sys.executable, "dm40_server.py"],
        cwd=str(ROOT),
        env=env,
        stdout=log_file,
        stderr=subprocess.STDOUT,
    )
    logs: list[str] = []
    try:
        if not wait_http(WORKBENCH_URL + "/api/vision/config"):
            raise RuntimeError("workbench / embedded vision backend did not start")
        init_path = build_init_script()
        with sync_playwright() as p:
            browser = p.chromium.launch(
                channel="msedge",
                headless=True,
                args=["--autoplay-policy=no-user-gesture-required"],
            )
            context = browser.new_context(
                viewport={"width": 1500, "height": 1050},
                permissions=["camera"],
            )
            page = context.new_page()
            page.on("console", lambda msg: logs.append(f"[{msg.type}] {msg.text}"))
            page.on("pageerror", lambda err: logs.append(f"PAGEERROR {err}"))
            page.add_init_script(path=str(init_path))
            page.goto(WORKBENCH_URL + "/?debug=1", wait_until="domcontentloaded")
            page.wait_for_function("Boolean(window.__visionWorkbench)", timeout=15000)
            page.wait_for_timeout(600)

            print("[1] camera ingress inside the original workbench")
            page.click("#cvStartLocal")
            page.wait_for_function(
                "window.__visionWorkbench.camera.active && window.__visionWorkbench.state.lastFrameSeq > 0",
                timeout=15000,
            )
            print("    camera chip:", page.locator("#cvCameraChip").inner_text())
            print("    GUM:", page.evaluate("window.__testCamera.calls"))

            print("[2] expand AI analysis and enable continuous monitoring")
            page.click("#cvToggleAnalysis")
            page.wait_for_function("document.querySelector('#cameraDock').classList.contains('expanded')", timeout=5000)
            page.wait_for_function("!document.querySelector('#cvMonitorToggle').disabled", timeout=5000)
            page.click("#cvMonitorToggle")
            page.wait_for_function(
                "window.__visionWorkbench.state.monitor && window.__visionWorkbench.state.activeFindings.length >= 1",
                timeout=20000,
            )
            page.wait_for_function(
                """() => {
                  const c = document.getElementById('cvOverlay');
                  const ctx = c.getContext('2d');
                  const data = ctx.getImageData(0, 0, c.width, c.height).data;
                  for (let i = 3; i < data.length; i += 4) if (data[i] > 0) return true;
                  return false;
                }""",
                timeout=10000,
            )
            active_text = page.locator("#cvActiveList").inner_text()
            assert "模拟测试异常" in active_text, active_text
            print("    monitor/overlay OK; active list:", active_text[:160].replace("\n", " | "))

            print("[3] alert click -> detail")
            page.locator(".cv-finding").first.click()
            page.wait_for_function(
                "document.querySelector('#cvDetail').textContent.includes('模拟测试异常')",
                timeout=5000,
            )
            print("    detail:", page.locator("#cvDetail").inner_text()[:240].replace("\n", " | "))
            page.screenshot(path=str(ART / "workbench_integrated_alerts.png"), full_page=True)

            print("[4] natural-language question through the fine-grained channel")
            page.click('.cv-tab[data-vtab="ask"]')
            page.fill("#cvQuestion", "当前画面是否有异常？请说明依据。")
            before = int(page.locator("#cvHistoryCount").inner_text())
            page.click("#cvAsk")
            page.wait_for_function(
                f"Number(document.querySelector('#cvHistoryCount').textContent) > {before}",
                timeout=20000,
            )
            page.wait_for_function(
                "document.querySelector('#cvAnswer').textContent.includes('后端已校验 JSON')",
                timeout=5000,
            )
            print("    answer:", page.locator("#cvAnswer").inner_text()[:260].replace("\n", " | "))
            page.screenshot(path=str(ART / "workbench_integrated_ask.png"), full_page=True)

            print("[5] history -> pin -> return to live overlay")
            page.click('.cv-tab[data-vtab="history"]')
            page.wait_for_function("document.querySelectorAll('#cvHistory .cv-history-card').length >= 1", timeout=5000)
            page.locator("#cvHistory .cv-history-card").first.click()
            page.wait_for_function(
                "window.__visionWorkbench.state.pinned !== null && document.querySelector('#cameraDock').classList.contains('expanded')",
                timeout=5000,
            )
            print("    pinned:", page.evaluate("window.__visionWorkbench.state.pinned?.analysisId"))
            page.wait_for_function(
                "document.querySelector('.cv-tab[data-vtab=\"alerts\"]').classList.contains('active')",
                timeout=5000,
            )
            page.click("#cvClearPinAlerts")
            page.wait_for_function("window.__visionWorkbench.state.pinned === null", timeout=5000)

            print("[6] live video clip analysis (MiniCPM video_url path)")
            page.click("#cvRealtimeToggle")
            page.wait_for_function(
                "window.__visionWorkbench.state.liveVideo?.active === true",
                timeout=10000,
            )
            page.wait_for_function(
                "window.__visionWorkbench.state.liveResults.length >= 1",
                timeout=30000,
            )
            print(
                "    live summary:",
                page.evaluate(
                    "window.__visionWorkbench.state.liveResults[0].entry.analysis.summary"
                ),
            )
            page.click("#cvRealtimeToggle")
            page.wait_for_function(
                "window.__visionWorkbench.state.liveVideo?.active === false",
                timeout=8000,
            )

            print("[7] stop camera releases the vision session")
            page.click("#cvStop")
            page.wait_for_function(
                "window.__visionWorkbench.state.sessionId === null && !window.__visionWorkbench.camera.active",
                timeout=15000,
            )
            print("    camera chip:", page.locator("#cvCameraChip").inner_text())
            page.screenshot(path=str(ART / "workbench_integrated_stopped.png"), full_page=True)
            browser.close()

        assert any("/v1/chat/completions" in item["path"] for item in fake.requests), fake.requests
        print("fake upstream requests:", len(fake.requests))
        print("WORKBENCH INTEGRATION E2E PASS")
        return 0
    except Exception:
        print("WORKBENCH INTEGRATION E2E FAILED")
        for line in logs[:60]:
            print("  ", line[:700])
        try:
            lines = log_path.read_text(encoding="utf-8", errors="replace").splitlines()
            print("--- server log tail ---")
            for line in lines[-30:]:
                print("  ", line[:700])
        except OSError:
            pass
        traceback.print_exc()
        return 1
    finally:
        try:
            server.terminate()
            server.wait(timeout=5)
        except Exception:
            try:
                server.kill()
            except Exception:
                pass
        log_file.close()
        fake.shutdown()
        fake.server_close()


if __name__ == "__main__":
    raise SystemExit(main())
