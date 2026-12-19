"""Server-side MiniCPM-V access through the ModelBest OpenAI-compatible API.

Official references:
* ModelBest Chat Completions: ``POST https://api.modelbest.cn/v1/chat/completions``
* MiniCPM-V 4.7 supports text, base64 ``image_url`` and base64 ``video_url``
  data URLs in the Chat Completions API.
* Thinking is off by default; we explicitly send
  ``chat_template_kwargs: {"enable_thinking": False}`` for low latency.
* The long-lived API key never leaves the server process.
"""
from __future__ import annotations

import asyncio
import json
import logging
import re
import time
from collections import Counter, deque
from datetime import datetime, timezone
from typing import Any

import aiohttp

from .config import Settings

logger = logging.getLogger("cloudvision")

_SECRET_PATTERN = re.compile(r"sk-[A-Za-z0-9_-]{6,}")


def redact(text: str, limit: int = 400) -> str:
    cleaned = _SECRET_PATTERN.sub("sk-***", str(text or ""))
    cleaned = cleaned.replace("\r", " ").replace("\n", " ")
    return cleaned[:limit]


def model_payload_options(model: str) -> dict:
    """MiniCPM-V 4.7 generation options shared by image, video and text calls.

    ``enable_thinking`` is false so the 1B model spends its output budget on the
    final JSON instead of a reasoning trace.  The parameter lives inside
    ``chat_template_kwargs`` per ModelBest's MiniCPM-V docs.
    """
    return {"chat_template_kwargs": {"enable_thinking": False}}


class ConfigurationError(RuntimeError):
    """Server is missing its ModelBest credentials."""


class BusyError(RuntimeError):
    """The model concurrency limit could not be acquired in time."""


class UpstreamError(RuntimeError):
    def __init__(self, message: str, *, status: int = 502, code: str = "", retryable: bool = False):
        super().__init__(message)
        self.status = status
        self.code = code
        self.retryable = retryable


class Telemetry:
    """Bounded in-memory request log plus counters (also mirrored to the log file)."""

    def __init__(self, max_entries: int = 100):
        self.started_at = time.time()
        self.counters: Counter[str] = Counter()
        self.recent: deque[dict] = deque(maxlen=max_entries)
        self._sequence = 0

    def record(
        self,
        kind: str,
        ok: bool,
        *,
        status: int = 0,
        latency_ms: int = 0,
        model: str = "",
        error: str = "",
        detail: str = "",
    ) -> None:
        self._sequence += 1
        entry = {
            "seq": self._sequence,
            "time": datetime.now(timezone.utc).isoformat(timespec="milliseconds"),
            "kind": kind,
            "ok": bool(ok),
            "status": int(status),
            "latencyMs": int(latency_ms),
            "model": model,
            "error": redact(error, 300) if error else "",
            "detail": redact(detail, 300) if detail else "",
        }
        self.counters[f"{kind}:{'ok' if ok else 'error'}"] += 1
        if status:
            self.counters[f"{kind}:status_{status}"] += 1
        self.recent.append(entry)
        log = logger.info if ok else logger.warning
        log(
            "kind=%s ok=%s status=%s latency_ms=%s model=%s error=%s detail=%s",
            kind,
            ok,
            status,
            latency_ms,
            model,
            entry["error"],
            entry["detail"],
        )

    def snapshot(self) -> dict:
        return {
            "uptimeSeconds": round(time.time() - self.started_at, 1),
            "counters": dict(self.counters),
            "recent": list(self.recent),
        }


def _extract_error(body: str) -> tuple[str, str]:
    """Return (message, code) from a ModelBest/OpenAI style error body."""
    try:
        data = json.loads(body)
    except (ValueError, TypeError):
        return redact(body, 300), ""
    if isinstance(data, dict):
        error = data.get("error") if isinstance(data.get("error"), dict) else data
        message = error.get("message") or error.get("msg") or data.get("message") or ""
        code = error.get("code") or data.get("code") or ""
        if message:
            return redact(str(message), 300), str(code)
        return redact(json.dumps(data, ensure_ascii=False), 300), str(code)
    return redact(body, 300), ""


class ModelGateway:
    """All ModelBest/MiniCPM calls go through one bounded concurrency gateway."""

    def __init__(self, settings: Settings, session: aiohttp.ClientSession, telemetry: Telemetry):
        self.settings = settings
        self.session = session
        self.telemetry = telemetry
        self._slots = asyncio.Semaphore(settings.max_concurrency)

    # ------------------------------------------------------------------ helpers
    def _require_vision(self) -> None:
        if not self.settings.api_key:
            raise ConfigurationError("后端未配置 MODELBEST_API_KEY，无法调用视觉模型")
        if not self.settings.api_base:
            raise ConfigurationError("后端未配置 MODELBEST_BASE_URL")

    async def _acquire(self) -> None:
        try:
            await asyncio.wait_for(self._slots.acquire(), timeout=self.settings.vision_timeout)
        except asyncio.TimeoutError as exc:
            raise BusyError("模型并发已满，请稍后再试") from exc

    @staticmethod
    def _retry_delay(attempt: int, response_headers: dict | None = None) -> float:
        if response_headers:
            raw = response_headers.get("Retry-After")
            if raw:
                try:
                    return max(0.0, min(5.0, float(raw)))
                except ValueError:
                    pass
        return min(4.0, 0.6 * (2**attempt))

    async def _chat_once(self, payload: dict) -> tuple[dict, int, int]:
        started = time.monotonic()
        headers = {
            "Authorization": f"Bearer {self.settings.api_key}",
            "Content-Type": "application/json",
        }
        timeout = aiohttp.ClientTimeout(total=self.settings.vision_timeout, sock_connect=10)
        async with self.session.post(
            self.settings.chat_url, json=payload, headers=headers, timeout=timeout
        ) as response:
            body_text = await response.text()
            status = response.status
            latency_ms = int((time.monotonic() - started) * 1000)
            if status != 200:
                message, code = _extract_error(body_text)
                retryable = status in (408, 409, 429, 500, 502, 503, 504)
                raise UpstreamError(
                    f"MiniCPM 视觉接口返回 {status}：{message}",
                    status=status,
                    code=code,
                    retryable=retryable,
                )
            try:
                data = json.loads(body_text)
            except ValueError as exc:
                raise UpstreamError("MiniCPM 视觉接口返回了非 JSON 响应") from exc
            return data, status, latency_ms

    async def _chat(self, payload: dict, *, kind: str) -> dict:
        self._require_vision()
        await self._acquire()
        try:
            last_error: UpstreamError | None = None
            for attempt in range(self.settings.max_retries + 1):
                try:
                    data, status, latency_ms = await self._chat_once(payload)
                except UpstreamError as exc:
                    last_error = exc
                    if exc.retryable and attempt < self.settings.max_retries:
                        await asyncio.sleep(self._retry_delay(attempt))
                        continue
                    self.telemetry.record(
                        kind,
                        False,
                        status=exc.status,
                        latency_ms=0,
                        model=str(payload.get("model", "")),
                        error=str(exc),
                    )
                    raise
                except (aiohttp.ClientError, asyncio.TimeoutError) as exc:
                    self.telemetry.record(
                        kind,
                        False,
                        status=0,
                        latency_ms=0,
                        model=str(payload.get("model", "")),
                        error=f"网络错误：{exc}",
                    )
                    raise UpstreamError(f"调用 MiniCPM 视觉接口失败：{exc}", status=502) from exc

                choices = data.get("choices") if isinstance(data, dict) else None
                if not isinstance(choices, list) or not choices:
                    self.telemetry.record(
                        kind,
                        False,
                        status=status,
                        latency_ms=latency_ms,
                        model=str(payload.get("model", "")),
                        error="响应缺少 choices",
                    )
                    raise UpstreamError("MiniCPM 视觉接口响应缺少 choices")
                choice = choices[0] if isinstance(choices[0], dict) else {}
                message = choice.get("message") if isinstance(choice.get("message"), dict) else {}
                content = message.get("content")
                if isinstance(content, list):
                    content = "".join(
                        str(part.get("text", "")) for part in content if isinstance(part, dict)
                    )
                if not isinstance(content, str):
                    content = ""
                usage = data.get("usage") if isinstance(data.get("usage"), dict) else {}
                finish_reason = choice.get("finish_reason")
                self.telemetry.record(
                    kind,
                    True,
                    status=status,
                    latency_ms=latency_ms,
                    model=str(payload.get("model", "")),
                    detail=f"finish_reason={finish_reason}",
                )
                return {
                    "content": content,
                    "reasoning": message.get("reasoning") or "",
                    "usage": usage,
                    "latencyMs": latency_ms,
                    "status": status,
                    "model": str(payload.get("model", "")),
                    "finishReason": finish_reason,
                }
            raise last_error or UpstreamError("未知上游错误")
        finally:
            self._slots.release()

    # --------------------------------------------------------------- public API
    @staticmethod
    def _image_content(image_bytes: bytes, mime: str, prompt: str) -> list[dict]:
        import base64

        encoded = base64.b64encode(image_bytes).decode("ascii")
        return [
            {"type": "text", "text": prompt},
            {
                "type": "image_url",
                "image_url": {"url": f"data:{mime};base64,{encoded}"},
            },
        ]

    @staticmethod
    def _video_content(video_bytes: bytes, mime: str, prompt: str) -> list[dict]:
        import base64

        encoded = base64.b64encode(video_bytes).decode("ascii")
        return [
            {"type": "text", "text": prompt},
            {
                "type": "video_url",
                "video_url": {"url": f"data:{mime};base64,{encoded}"},
            },
        ]

    async def analyze_image(
        self, image_bytes: bytes, mime: str, prompt: str, *, kind: str = "monitor"
    ) -> dict:
        """Call MiniCPM-V with one image and a JSON prompt."""
        self._require_vision()
        model = (
            self.settings.monitor_model if kind == "monitor" else self.settings.question_model
        )
        payload = {
            "model": model,
            "messages": [
                {
                    "role": "user",
                    "content": self._image_content(image_bytes, mime, prompt),
                }
            ],
            "response_format": {"type": "json_object"},
            "stream": False,
            **model_payload_options(model),
        }
        return await self._chat(payload, kind=kind)

    async def analyze_video(
        self, video_bytes: bytes, mime: str, prompt: str, *, kind: str = "video"
    ) -> dict:
        """Call MiniCPM-V with a short video clip and a JSON prompt."""
        self._require_vision()
        model = self.settings.video_model
        payload = {
            "model": model,
            "messages": [
                {
                    "role": "user",
                    "content": self._video_content(video_bytes, mime, prompt),
                }
            ],
            "response_format": {"type": "json_object"},
            "stream": False,
            **model_payload_options(model),
        }
        return await self._chat(payload, kind=kind)

    async def ping(self) -> dict:
        """Small text-only JSON request used by the connectivity self-test."""
        payload = {
            "model": self.settings.question_model,
            "messages": [
                {
                    "role": "user",
                    "content": [
                        {
                            "type": "text",
                            "text": '这是连通性测试。只返回 JSON：{"ok":true,"message":"pong"}',
                        }
                    ],
                }
            ],
            "response_format": {"type": "json_object"},
            "stream": False,
            **model_payload_options(self.settings.question_model),
        }
        return await self._chat(payload, kind="ping")
