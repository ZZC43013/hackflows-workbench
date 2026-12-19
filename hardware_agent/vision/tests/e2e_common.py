"""Shared helpers for the optional real-API browser E2E tests.

These tests need Playwright (Python), Microsoft Edge/Chromium and real ModelBest
credentials in the server-side .env.  They are intentionally separate from the
offline unit/integration tests so ``unittest discover`` stays fast and free.
"""
from __future__ import annotations

import base64
import json
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
ART = Path(__file__).resolve().parent / "artifacts"
BASE = "http://127.0.0.1:8770"

INIT_JS = """
(() => {
  const IMAGES = __IMAGES__;
  const loaded = {};
  for (const [key, src] of Object.entries(IMAGES)) {
    const img = new Image(); img.src = src; img.onload = () => { loaded[key] = img; };
  }
  window.__testCamera = {
    key: 'burn',
    calls: [],
    setImage(key) { this.key = key; },
  };
  let audioContext = null;
  const waitLoaded = (key) => new Promise((resolve) => {
    const check = () => loaded[key] ? resolve(loaded[key]) : setTimeout(check, 30);
    check();
  });
  const makeVideoTrack = async () => {
    const img = await waitLoaded(window.__testCamera.key);
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth; canvas.height = img.naturalHeight;
    const ctx = canvas.getContext('2d'); ctx.drawImage(img, 0, 0);
    const stream = canvas.captureStream(10);
    const timer = setInterval(() => {
      const cur = loaded[window.__testCamera.key] || img;
      if (cur.naturalWidth !== canvas.width || cur.naturalHeight !== canvas.height) {
        canvas.width = cur.naturalWidth; canvas.height = cur.naturalHeight;
      }
      ctx.drawImage(cur, 0, 0, canvas.width, canvas.height);
    }, 120);
    stream.getVideoTracks()[0].addEventListener('ended', () => clearInterval(timer));
    return stream.getVideoTracks()[0];
  };
  const makeAudioTrack = () => {
    // Test-only low-level tone.  The real UI never fabricates audio; it only
    // uses a real microphone track when the user opts in.
    audioContext = audioContext || new (window.AudioContext || window.webkitAudioContext)();
    const osc = audioContext.createOscillator();
    osc.frequency.value = 180;
    const gain = audioContext.createGain();
    gain.gain.value = 0.000001;
    const dest = audioContext.createMediaStreamDestination();
    osc.connect(gain).connect(dest);
    osc.start();
    return dest.stream.getAudioTracks()[0];
  };
  const makeStream = async (constraints) => {
    window.__testCamera.calls.push(constraints);
    const tracks = [];
    if (constraints && constraints.video) tracks.push(await makeVideoTrack());
    if (constraints && constraints.audio) tracks.push(makeAudioTrack());
    if (!tracks.length) throw new DOMException('no tracks requested', 'NotFoundError');
    return new MediaStream(tracks);
  };
  const install = () => {
    if (!navigator.mediaDevices) { setTimeout(install, 50); return; }
    navigator.mediaDevices.getUserMedia = async (constraints) => makeStream(constraints);
    navigator.mediaDevices.getDisplayMedia = async () => makeStream({ video: true, audio: false });
  };
  install();
})();
"""


def data_url(path: Path) -> str:
    mime = "image/png" if path.suffix.lower() == ".png" else "image/jpeg"
    return f"data:{mime};base64," + base64.b64encode(path.read_bytes()).decode("ascii")


def build_init_script() -> Path:
    ART.mkdir(parents=True, exist_ok=True)
    images = {
        "burn": data_url(ROOT / "vision" / "tests" / "fixtures" / "pcb_burn.jpg"),
        "normal": data_url(ROOT / "vision" / "tests" / "fixtures" / "pcb_normal.jpg"),
    }
    path = ART / "e2e_camera_init.js"
    path.write_text(INIT_JS.replace("__IMAGES__", json.dumps(images)), encoding="utf-8")
    return path


def server_healthy() -> bool:
    try:
        with urllib.request.urlopen(BASE + "/api/vision/health", timeout=1.0) as response:
            return response.status == 200
    except Exception:
        return False


def ensure_server() -> subprocess.Popen | None:
    """Start the backend if it is not already running; return the process."""
    if server_healthy():
        return None
    proc = subprocess.Popen(
        [sys.executable, "-m", "vision.server"],
        cwd=str(ROOT),
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    for _ in range(60):
        time.sleep(0.25)
        if server_healthy():
            return proc
        if proc.poll() is not None:
            break
    proc.terminate()
    raise RuntimeError("Cloud Vision server did not start on " + BASE)


def stop_server(proc: subprocess.Popen | None) -> None:
    if proc is None:
        return
    try:
        proc.terminate()
        proc.wait(timeout=5)
    except Exception:
        try:
            proc.kill()
        except Exception:
            pass


def wait_until(page, expression, timeout_ms, label, arg=None):
    try:
        page.wait_for_function(expression, arg=arg, timeout=timeout_ms)
    except Exception:
        print(f"TIMEOUT: {label}")
        try:
            print("camera:", page.locator("#cameraBadge").inner_text())
            print("realtime:", page.locator("#realtimeState").inner_text().replace("\n", " | ")[:1000])
            print("realtime badge:", page.locator("#realtimeBadge").inner_text())
            print("history:", page.locator("#historyCount").inner_text(), "active:", page.locator("#activeCount").inner_text())
            print("conversation:", page.locator("#realtimeConversation").inner_text()[:1000])
            print("toast:", page.locator("#toast").inner_text())
        except Exception:
            pass
        raise
