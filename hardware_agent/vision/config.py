"""Environment driven configuration for MiniCPM-V via ModelBest.

Secrets live only in the server process environment (or a server-side .env
file).  Nothing in this module is ever sent to the browser: the frontend only
receives boolean flags and public model names.
"""
from __future__ import annotations

import os
import re
from dataclasses import dataclass
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

DEFAULT_API_BASE = "https://api.modelbest.cn/v1"
DEFAULT_MODEL = "MiniCPM-V-4.7-1B"


def _load_dotenv(path: Path) -> None:
    """Minimal .env loader; real process environment always wins."""
    try:
        text = path.read_text(encoding="utf-8")
    except OSError:
        return
    for raw in text.splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in ("'", '"'):
            value = value[1:-1]
        if re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", key) and key not in os.environ:
            os.environ[key] = value


def _env(name: str, default: str = "") -> str:
    return (os.environ.get(name) or default).strip()


def _int(name: str, default: int, minimum: int, maximum: int) -> int:
    try:
        value = int(_env(name, str(default)))
    except ValueError:
        value = default
    return max(minimum, min(maximum, value))


def _float(name: str, default: float, minimum: float, maximum: float) -> float:
    try:
        value = float(_env(name, str(default)))
    except ValueError:
        value = default
    return max(minimum, min(maximum, value))


@dataclass(frozen=True)
class Settings:
    api_key: str
    api_base: str
    monitor_model: str
    question_model: str
    video_model: str
    dm40_url: str
    monitor_interval: float
    snapshot_interval: float
    vision_timeout: float
    max_concurrency: int
    max_retries: int
    max_sessions: int
    max_history: int
    resolve_after_misses: int
    reopen_window: float
    session_idle_ttl: float
    max_frame_bytes: int
    max_video_bytes: int
    max_question_chars: int
    host: str
    port: int
    log_path: Path
    live_clip_seconds: float
    live_fps: int
    workbench_url: str

    @property
    def vision_configured(self) -> bool:
        return bool(self.api_key and self.api_base)

    @property
    def configured(self) -> bool:
        return self.vision_configured

    @property
    def chat_url(self) -> str:
        return f"{self.api_base.rstrip('/')}/chat/completions"

    @classmethod
    def from_env(cls, env_file: Path | None = None) -> "Settings":
        _load_dotenv(env_file if env_file is not None else ROOT / ".env")
        base_model = _env("MODELBEST_MODEL") or DEFAULT_MODEL
        legacy_vision = _env("MODELBEST_VISION_MODEL")
        monitor_model = _env("MODELBEST_MONITOR_MODEL") or legacy_vision or base_model
        question_model = _env("MODELBEST_QUESTION_MODEL") or legacy_vision or base_model
        video_model = _env("MODELBEST_VIDEO_MODEL") or legacy_vision or base_model

        # Default background inspection cadence is 0.5s; the effective model
        # request cadence is bounded by API latency because old frames overwrite.
        monitor_interval = _float("VISION_MONITOR_INTERVAL", 0.5, 0.5, 2.0)
        snapshot_interval = _float("VISION_SNAPSHOT_INTERVAL", 0.5, 0.5, 2.0)

        return cls(
            api_key=_env("MODELBEST_API_KEY"),
            api_base=_env("MODELBEST_BASE_URL", DEFAULT_API_BASE),
            monitor_model=monitor_model,
            question_model=question_model,
            video_model=video_model,
            dm40_url=_env("DM40_URL", "http://127.0.0.1:8765"),
            monitor_interval=monitor_interval,
            snapshot_interval=snapshot_interval,
            vision_timeout=_float("VISION_HTTP_TIMEOUT", 60.0, 5.0, 180.0),
            max_concurrency=_int("VISION_MAX_CONCURRENCY", 2, 1, 16),
            max_retries=_int("VISION_MAX_RETRIES", 2, 0, 5),
            max_sessions=_int("VISION_MAX_SESSIONS", 8, 1, 64),
            max_history=_int("VISION_MAX_HISTORY", 200, 10, 2000),
            resolve_after_misses=_int("VISION_RESOLVE_AFTER_MISSES", 2, 1, 10),
            reopen_window=_float("VISION_REOPEN_WINDOW", 60.0, 0.0, 3600.0),
            session_idle_ttl=_float("VISION_SESSION_IDLE_TTL", 1800.0, 60.0, 86400.0),
            max_frame_bytes=_int("VISION_MAX_FRAME_BYTES", 2_500_000, 100_000, 20_000_000),
            max_video_bytes=_int("VISION_MAX_VIDEO_BYTES", 5_000_000, 100_000, 20_000_000),
            max_question_chars=_int("VISION_MAX_QUESTION_CHARS", 1000, 20, 4000),
            host=_env("VISION_HOST", "127.0.0.1"),
            port=_int("VISION_PORT", 8770, 1, 65535),
            log_path=Path(_env("VISION_LOG_PATH", str(ROOT / "logs" / "vision.log"))),
            live_clip_seconds=_float("VISION_LIVE_CLIP_SECONDS", 1.5, 0.8, 5.0),
            live_fps=_int("VISION_LIVE_FPS", 5, 1, 10),
            workbench_url=_env("WORKBENCH_URL", "http://localhost:8765/"),
        )

    def public_config(self) -> dict:
        """Safe subset for the browser. Never includes the API key."""
        return {
            "configured": self.configured,
            "provider": "ModelBest",
            "visionConfigured": self.vision_configured,
            "monitorModel": self.monitor_model,
            "questionModel": self.question_model,
            "videoModel": self.video_model,
            "visionModel": self.question_model,
            "monitorIntervalMs": int(self.monitor_interval * 1000),
            "snapshotIntervalMs": int(self.snapshot_interval * 1000),
            "maxQuestionChars": self.max_question_chars,
            "maxFrameBytes": self.max_frame_bytes,
            "maxVideoBytes": self.max_video_bytes,
            "liveVideo": {
                "model": self.video_model,
                "clipSeconds": self.live_clip_seconds,
                "fps": self.live_fps,
                "maxBytes": self.max_video_bytes,
            },
        }
