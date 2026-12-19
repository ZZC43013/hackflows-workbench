"""Shared helpers for the offline/automated tests (no real API calls)."""
from __future__ import annotations

import asyncio
import json
import tempfile
from collections import deque
from pathlib import Path

from vision.config import Settings

ROOT = Path(__file__).resolve().parents[2]
FIXTURES = Path(__file__).resolve().parent / "fixtures"


def make_settings(**overrides) -> Settings:
    base = dict(
        api_key="test-key",
        api_base="http://127.0.0.1:9/v1",
        monitor_model="test-vision-monitor",
        question_model="test-vision-question",
        video_model="test-vision-video",
        dm40_url="http://127.0.0.1:1",
        monitor_interval=0.05,
        snapshot_interval=0.05,
        vision_timeout=5.0,
        max_concurrency=2,
        max_retries=0,
        max_sessions=8,
        max_history=50,
        resolve_after_misses=2,
        reopen_window=60.0,
        session_idle_ttl=1800.0,
        max_frame_bytes=2_500_000,
        max_video_bytes=2_500_000,
        max_question_chars=1000,
        host="127.0.0.1",
        port=0,
        log_path=Path(tempfile.gettempdir()) / "vision-tests.log",
        live_clip_seconds=1.5,
        live_fps=5,
        workbench_url="http://localhost:8765/",
    )
    base.update(overrides)
    return Settings(**base)


def analysis_raw(title="疑似元件过热", bbox=None, severity="high", confidence=0.9, detail="测试细节"):
    return {
        "type": "analysis",
        "summary": "测试结论",
        "observations": ["测试观察"],
        "findings": [
            {
                "id": "finding_001",
                "title": title,
                "detail": detail,
                "severity": severity,
                "confidence": confidence,
                "bbox": bbox
                if bbox is not None
                else {"x": 100, "y": 100, "width": 200, "height": 200},
                "evidence": "测试证据",
                "recommendation": "测试建议",
            }
        ],
        "limitations": ["测试局限"],
    }


EMPTY_ANALYSIS = json.dumps(
    {
        "type": "analysis",
        "summary": "画面正常",
        "observations": [],
        "findings": [],
        "limitations": [],
    },
    ensure_ascii=False,
)


def analysis_json(**kwargs) -> str:
    return json.dumps(analysis_raw(**kwargs), ensure_ascii=False)


def make_result(content: str, model: str = "fake-model") -> dict:
    return {
        "content": content,
        "latencyMs": 3,
        "model": model,
        "usage": {},
        "status": 200,
    }


class FakeGateway:
    """ModelGateway stand-in for CameraSession/monitor unit tests."""

    def __init__(self, responses=None, on_call=None):
        self.responses = deque(responses or [])
        self.on_call = on_call
        self.calls: list[dict] = []

    async def analyze_image(self, image_bytes, mime, prompt, *, kind="monitor"):
        call = {"image": bytes(image_bytes), "mime": mime, "prompt": prompt, "kind": kind}
        return await self._respond(call)

    async def analyze_video(self, video_bytes, mime, prompt, *, kind="video"):
        call = {"video": bytes(video_bytes), "mime": mime, "prompt": prompt, "kind": kind}
        return await self._respond(call)

    async def _respond(self, call):
        index = len(self.calls)
        self.calls.append(call)
        if self.on_call is not None:
            result = self.on_call(index, call)
            if asyncio.iscoroutine(result):
                result = await result
            if result is not None:
                return result
        item = self.responses.popleft() if self.responses else EMPTY_ANALYSIS
        if isinstance(item, BaseException):
            raise item
        if isinstance(item, str):
            return make_result(item)
        return item
