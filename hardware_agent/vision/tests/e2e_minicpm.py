"""Real-API E2E: workbench + MiniCPM-V-4.7-1B live video analysis.

Requires the workbench server to be running (``start_workbench.bat``) and real
ModelBest credentials in the server-side .env.  This consumes a small number of
token credits.  It drives the integrated workbench page at 127.0.0.1:8765,
records short MP4 clips through the deterministic test camera, and verifies
that MiniCPM-V returns a structured live-video analysis.

    python -m vision.tests.e2e_minicpm
"""
from __future__ import annotations

import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from vision.tests.e2e_common import ART, build_init_script  # noqa: E402
from playwright.sync_api import sync_playwright  # noqa: E402

BASE = "http://127.0.0.1:8765"


def main() -> int:
    try:
        with urllib.request.urlopen(BASE + "/api/vision/config", timeout=5) as response:
            if response.status != 200:
                raise RuntimeError("workbench is not ready")
    except Exception as exc:
        print("FAIL: start the workbench first (start_workbench.bat):", exc)
        return 2

    logs: list[str] = []
    with sync_playwright() as p:
        browser = p.chromium.launch(
            channel="msedge",
            headless=True,
            args=["--autoplay-policy=no-user-gesture-required"],
        )
        context = browser.new_context(viewport={"width": 1500, "height": 1050}, permissions=["camera"])
        page = context.new_page()
        page.on("console", lambda msg: logs.append(f"[{msg.type}] {msg.text}"))
        page.on("pageerror", lambda err: logs.append(f"PAGEERROR {err}"))
        page.add_init_script(path=str(build_init_script()))
        try:
            page.goto(BASE + "/?debug=1", wait_until="domcontentloaded")
            page.wait_for_function("Boolean(window.__visionWorkbench)", timeout=20000)
            page.wait_for_timeout(800)
            page.click("#cvStartLocal")
            page.wait_for_function(
                "window.__visionWorkbench.camera.active && window.__visionWorkbench.state.sessionId",
                timeout=15000,
            )
            page.click("#cvToggleAnalysis")
            page.wait_for_function("!document.querySelector('#cvRealtimeToggle').disabled", timeout=5000)
            page.wait_for_timeout(300)
            print("starting MiniCPM-V live video...")
            page.click("#cvRealtimeToggle")
            page.wait_for_function(
                "window.__visionWorkbench.state.liveVideo?.active === true",
                timeout=10000,
            )
            page.wait_for_function(
                "window.__visionWorkbench.state.liveResults.length >= 1",
                timeout=60000,
            )
            page.click('.cv-tab[data-vtab="realtime"]')
            page.wait_for_timeout(500)
            live_state = page.evaluate("window.__visionWorkbench.state.liveState")
            results = page.evaluate(
                "window.__visionWorkbench.state.liveResults.map(x => ({"
                "id:x.entry.analysisId, kind:x.entry.kind, model:x.entry.model,"
                "summary:x.entry.analysis?.summary, findings:x.entry.analysis?.findings?.length,"
                "video:x.entry.video, latencyMs:x.entry.totalLatencyMs}))"
            )
            print("live state:", live_state)
            print("live results:", results)
            print("live pane:", page.locator("#cvPaneRealtime").inner_text()[:1200].replace("\n", " | "))
            assert results, "no live-video analysis returned"
            assert any(item["kind"] == "video" for item in results), results
            assert all(item["model"] for item in results), results
            page.screenshot(path=str(ART / "workbench_minicpm_live_video.png"), full_page=True)
            page.click("#cvRealtimeToggle")
            page.wait_for_function(
                "window.__visionWorkbench.state.liveVideo?.active === false",
                timeout=8000,
            )
            page.click("#cvStop")
            page.wait_for_function("window.__visionWorkbench.state.sessionId === null", timeout=15000)
            print("REAL MINICPM LIVE VIDEO E2E PASS")
            return 0
        finally:
            for line in logs[:20]:
                print("page:", line[:500])
            browser.close()


if __name__ == "__main__":
    raise SystemExit(main())
