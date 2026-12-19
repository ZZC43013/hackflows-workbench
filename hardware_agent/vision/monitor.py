"""Camera session, background visual monitoring and finding de-duplication.

A session owns the *latest* frame only.  Frames are pushed by the browser at
~1 fps; the background task analyses the newest frame on a 0.5s cadence.  If an
analysis is still running, newer frames simply overwrite the latest slot, so
old frames never pile up.  Live video clips are analysed through the same
MiniCPM gateway and share active findings/history with the image channels.
"""
from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import secrets
import time
from collections import deque
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Awaitable, Callable

from .board_context import hardware_is_measuring, normalize_probe_contacts
from .config import Settings
from .model_client import BusyError, ConfigurationError, ModelGateway, Telemetry, UpstreamError
from .prompts import live_video_prompt, monitor_prompt, question_prompt
from .protocol import (
    ANOMALY_SEVERITIES,
    AnalysisValidationError,
    match_score,
    normalize_analysis,
    parse_model_json,
)

logger = logging.getLogger("cloudvision")


def _iso_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds")


class SessionError(RuntimeError):
    """Base class for session level errors that map to HTTP 4xx."""


class SessionNotFound(SessionError):
    pass


class SessionBusy(SessionError):
    pass


class NoFrameError(SessionError):
    pass


@dataclass
class VideoClip:
    data: bytes
    mime: str
    duration_ms: int = 0
    captured_at_ms: int | None = None
    received_at_ms: int | None = None
    width: int | None = None
    height: int | None = None

    def public(self) -> dict:
        return {
            "mime": self.mime,
            "bytes": len(self.data),
            "durationMs": int(self.duration_ms),
            "capturedAtMs": self.captured_at_ms,
            "receivedAtMs": self.received_at_ms,
            "width": self.width,
            "height": self.height,
        }


@dataclass
class Frame:
    seq: int
    data: bytes
    mime: str
    captured_at_ms: int
    received_at_ms: int
    width: int | None = None
    height: int | None = None

    def public(self, now_ms: int | None = None) -> dict:
        return {
            "seq": self.seq,
            "mime": self.mime,
            "capturedAtMs": self.captured_at_ms,
            "receivedAtMs": self.received_at_ms,
            "ageMs": max(0, (now_ms or int(time.time() * 1000)) - self.received_at_ms),
            "width": self.width,
            "height": self.height,
        }


def _public_finding(item: dict) -> dict:
    return {key: value for key, value in item.items() if not key.startswith("_")}


class CameraSession:
    def __init__(
        self,
        session_id: str,
        settings: Settings,
        gateway: ModelGateway,
        telemetry: Telemetry,
        hardware_provider: Callable[[], Awaitable[dict | None]] | None = None,
        *,
        now: Callable[[], float] = time.time,
    ):
        self.id = session_id
        self.settings = settings
        self.gateway = gateway
        self.telemetry = telemetry
        self.hardware_provider = hardware_provider
        self._now = now

        self.latest_frame: Frame | None = None
        self._frame_seq = 0
        self._last_analyzed_seq = -1
        self.hardware: dict = {}
        self.hardware_checked_at = 0.0

        self.monitor_enabled = False
        self._monitor_task: asyncio.Task | None = None
        self._question_inflight = False
        self._video_inflight = False
        self._closed = False
        self.busy = False

        self.active: list[dict] = []
        self.resolved: list[dict] = []
        self._finding_counter = 0
        self._analysis_counter = 0
        self._event_seq = 0
        self.events: deque[dict] = deque(maxlen=max(400, settings.max_history * 2))
        self.analysis_history: deque[dict] = deque(maxlen=settings.max_history)
        self.subscribers: set[asyncio.Queue] = set()

        self.created_at = self._now()
        self.last_activity = self.created_at
        self.last_error = ""
        self.stats = {
            "framesReceived": 0,
            "framesAnalyzed": 0,
            "analyses": 0,
            "questions": 0,
            "videos": 0,
            "alerts": 0,
            "errors": 0,
            "lastLatencyMs": None,
        }

    # ------------------------------------------------------------------ events
    @property
    def monitor_task(self) -> asyncio.Task | None:
        return self._monitor_task

    def _next_event(
        self,
        event_type: str,
        data: dict | None = None,
        *,
        emit: bool = True,
    ) -> dict:
        self._event_seq += 1
        event = {
            "seq": self._event_seq,
            "type": event_type,
            "sessionId": self.id,
            "timestamp": _iso_now(),
            **(data or {}),
        }
        if emit:
            self.events.append(event)
            for queue in list(self.subscribers):
                try:
                    queue.put_nowait(event)
                except asyncio.QueueFull:
                    with contextlib.suppress(asyncio.QueueEmpty):
                        queue.get_nowait()
                    with contextlib.suppress(asyncio.QueueFull):
                        queue.put_nowait(event)
        return event

    def subscribe(self) -> tuple[asyncio.Queue, list[dict]]:
        queue: asyncio.Queue = asyncio.Queue(maxsize=200)
        self.subscribers.add(queue)
        return queue, list(self.events)

    def unsubscribe(self, queue: asyncio.Queue) -> None:
        self.subscribers.discard(queue)

    async def emit_status(self, note: str = "") -> None:
        frame = self.latest_frame
        self._next_event(
            "status",
            {
                "monitor": self.monitor_enabled,
                "busy": self.busy,
                "videoInflight": self._video_inflight,
                "frame": frame.public() if frame else None,
                "activeCount": len(self.active),
                "lastError": self.last_error or None,
                "note": note or None,
                "stats": dict(self.stats),
            },
        )

    async def emit_error(self, message: str, *, context: str = "") -> None:
        self.last_error = message
        self.stats["errors"] += 1
        self._next_event(
            "error",
            {"message": message, "context": context or None, "lastError": message},
        )
        if self.monitor_enabled:
            await self.emit_status()

    # ------------------------------------------------------------------ frames
    def set_frame(
        self,
        data: bytes,
        mime: str,
        *,
        captured_at_ms: int | None = None,
        width: int | None = None,
        height: int | None = None,
        hardware: dict | None = None,
    ) -> Frame:
        if self._closed:
            raise SessionNotFound("会话已关闭")
        now_ms = int(self._now() * 1000)
        self._frame_seq += 1
        frame = Frame(
            seq=self._frame_seq,
            data=data,
            mime=mime,
            captured_at_ms=int(captured_at_ms) if captured_at_ms else now_ms,
            received_at_ms=now_ms,
            width=width,
            height=height,
        )
        self.latest_frame = frame
        self.last_activity = self._now()
        self.stats["framesReceived"] += 1
        if isinstance(hardware, dict) and hardware:
            self.hardware = self._sanitize_hardware(hardware)
        return frame

    @staticmethod
    def _sanitize_hardware(hardware: dict) -> dict:
        allowed = {
            "connected",
            "device",
            "value",
            "numericValue",
            "unit",
            "mode",
            "range",
            "battery",
            "charging",
            "hold",
            "relative",
            "status",
        }
        return {key: value for key, value in hardware.items() if key in allowed}

    async def _current_hardware(self) -> dict:
        if self.hardware_provider is not None:
            try:
                supplied = await asyncio.wait_for(self.hardware_provider(), timeout=2.0)
                if isinstance(supplied, dict) and supplied.get("available") is not False:
                    # A provider may return the DM40 state directly.
                    cleaned = self._sanitize_hardware(supplied)
                    if cleaned:
                        self.hardware = cleaned
            except Exception:  # hardware context must never break analysis
                pass
        return dict(self.hardware)

    # --------------------------------------------------------------- monitoring
    async def set_monitor(self, enabled: bool) -> None:
        self.last_activity = self._now()
        if enabled:
            if self._closed:
                raise SessionNotFound("会话已关闭")
            if self.monitor_enabled and self._monitor_task and not self._monitor_task.done():
                return
            self.monitor_enabled = True
            self.last_error = ""
            self._monitor_task = asyncio.create_task(self._monitor_loop(), name=f"monitor-{self.id}")
            await self.emit_status("持续监控已启动")
        else:
            self.monitor_enabled = False
            task = self._monitor_task
            self._monitor_task = None
            if task and not task.done():
                task.cancel()
                with contextlib.suppress(asyncio.CancelledError):
                    await task
            await self.emit_status("持续监控已暂停")

    async def _monitor_loop(self) -> None:
        try:
            while self.monitor_enabled and not self._closed:
                await asyncio.sleep(self.settings.monitor_interval)
                if not self.monitor_enabled or self._closed:
                    break
                frame = self.latest_frame
                if frame is None:
                    continue
                if frame.seq == self._last_analyzed_seq:
                    # No new picture since the last analysis: do not spend tokens
                    # re-reporting an unchanged frame.
                    continue
                self._last_analyzed_seq = frame.seq
                self.stats["framesAnalyzed"] += 1
                try:
                    await self._run_analysis("monitor", frame)
                except asyncio.CancelledError:
                    raise
                except (UpstreamError, AnalysisValidationError, ConfigurationError, BusyError) as exc:
                    await self.emit_error(str(exc), context="monitor")
                except Exception as exc:  # keep the monitor alive on unexpected errors
                    logger.exception("unexpected monitor failure")
                    await self.emit_error(f"监控任务异常：{exc}", context="monitor")
        except asyncio.CancelledError:
            pass

    # ------------------------------------------------------------------ asking
    async def ask(self, question: str, frame: Frame | None = None) -> dict:
        if self._closed:
            raise SessionNotFound("会话已关闭")
        self.last_activity = self._now()
        question = (question or "").strip()
        if not question:
            raise ValueError("问题不能为空")
        if len(question) > self.settings.max_question_chars:
            raise ValueError(f"问题过长（最多 {self.settings.max_question_chars} 字符）")
        frame = frame or self.latest_frame
        if frame is None:
            raise NoFrameError("还没有摄像头画面，无法分析")
        if self._question_inflight:
            raise SessionBusy("上一轮提问仍在分析中，请稍后")
        self._question_inflight = True
        try:
            result = await self._run_analysis("question", frame, question=question)
            if result is None:
                raise UpstreamError("视觉分析失败", status=502)
            return result
        finally:
            self._question_inflight = False

    async def analyze_video(
        self,
        video_bytes: bytes,
        mime: str,
        *,
        question: str | None = None,
        duration_ms: int = 0,
        captured_at_ms: int | None = None,
        width: int | None = None,
        height: int | None = None,
    ) -> dict:
        """Analyse one short live-stream video clip with MiniCPM-V."""
        if self._closed:
            raise SessionNotFound("会话已关闭")
        self.last_activity = self._now()
        question = (question or "").strip() or None
        if question and len(question) > self.settings.max_question_chars:
            raise ValueError(f"问题过长（最多 {self.settings.max_question_chars} 字符）")
        if self._video_inflight:
            raise SessionBusy("上一段实时视频仍在分析中，请稍后")
        if not video_bytes:
            raise ValueError("视频片段为空")
        clip = VideoClip(
            data=video_bytes,
            mime=mime,
            duration_ms=max(0, int(duration_ms)),
            captured_at_ms=captured_at_ms,
            received_at_ms=int(self._now() * 1000),
            width=width,
            height=height,
        )
        self._video_inflight = True
        try:
            result = await self._run_analysis("video", None, question=question, video=clip)
            if result is None:
                raise UpstreamError("视频分析失败", status=502)
            return result
        finally:
            self._video_inflight = False

    # ------------------------------------------------------------------ analysis
    async def _run_analysis(
        self,
        kind: str,
        frame: Frame | None = None,
        *,
        question: str | None = None,
        video: VideoClip | None = None,
    ) -> dict | None:
        started = time.monotonic()
        self.busy = True
        try:
            hardware = await self._current_hardware()
            if video is not None:
                prompt = live_video_prompt(question, hardware)
                model = self.settings.video_model
            elif kind == "question":
                prompt = question_prompt(question or "", hardware)
                model = self.settings.question_model
            else:
                prompt = monitor_prompt(hardware)
                model = self.settings.monitor_model
            validation_attempt = 0
            while True:
                if video is not None:
                    upstream = await self.gateway.analyze_video(
                        video.data, video.mime, prompt, kind="video"
                    )
                else:
                    assert frame is not None
                    upstream = await self.gateway.analyze_image(
                        frame.data, frame.mime, prompt, kind=kind
                    )
                try:
                    raw = parse_model_json(upstream.get("content", ""))
                    analysis = normalize_analysis(raw, source=kind)
                    break
                except AnalysisValidationError as exc:
                    self.telemetry.record(
                        "parse",
                        False,
                        model=model,
                        error=str(exc),
                    )
                    # One corrective retry: the 1B model may wrap JSON in a
                    # markdown fence or omit a nested finding field.
                    if validation_attempt >= 1:
                        raise
                    validation_attempt += 1
                    subject = "同一段视频" if video is not None else "同一张图片"
                    prompt = (
                        prompt
                        + "\n\n【格式纠正】上一次输出未通过后端 JSON 结构校验，原因："
                        + str(exc)
                        + f"。请对{subject}重新输出一个完整、闭合的 JSON 对象，"
                        "必须包含 type=\"analysis\"、measuring、probes（每条含 component、pin、net、position3d）、"
                        "summary、observations、findings、limitations，除 JSON 外不要输出任何字符。"
                    )

            # Validate and enrich any table-probe contacts.  The model is asked
            # to copy the selected board pin's net/position3d; those values are
            # checked against the board export and any invalid/missing value is
            # replaced by the authoritative board data.  When the DM40A is not
            # measuring, whatever the model said is cleared.
            probe_info = normalize_probe_contacts(raw, hardware)
            analysis["measuring"] = probe_info["measuring"]
            analysis["probes"] = probe_info["probes"]
            analysis["dm40Measuring"] = hardware_is_measuring(hardware)
            for note in probe_info["limitations"]:
                if note and note not in analysis["limitations"]:
                    analysis["limitations"].append(note)

            latency_ms = upstream.get("latencyMs", int((time.monotonic() - started) * 1000))
            total_ms = int((time.monotonic() - started) * 1000)
            self.stats["analyses"] += 1
            if kind == "question":
                self.stats["questions"] += 1
            if video is not None:
                self.stats["videos"] += 1
            self.stats["lastLatencyMs"] = latency_ms
            self.last_error = ""
            analysis_id = f"ana_{self._analysis_counter:06d}"
            self._analysis_counter += 1
            timestamp = _iso_now()
            entry = {
                "analysisId": analysis_id,
                "kind": kind,
                "timestamp": timestamp,
                "question": question,
                "analysis": analysis,
                "latencyMs": latency_ms,
                "totalLatencyMs": total_ms,
                "model": upstream.get("model") or model,
                "usage": upstream.get("usage") or {},
                "frame": frame.public() if frame else None,
                "video": video.public() if video else None,
            }
            self.analysis_history.append(entry)

            alerts, resolutions = self._apply_findings(analysis, kind, timestamp, analysis_id)
            active_public = [_public_finding(item) for item in self.active]
            self._next_event(
                "analysis",
                {
                    "analysisId": analysis_id,
                    "kind": kind,
                    "question": question,
                    "analysis": analysis,
                    "latencyMs": latency_ms,
                    "totalLatencyMs": total_ms,
                    "model": entry["model"],
                    "timestamp": timestamp,
                    "frame": frame.public() if frame else None,
                    "video": video.public() if video else None,
                    "activeFindings": active_public,
                    "history": entry,
                },
            )
            for alert in alerts:
                self._next_event("alert", alert)
            for resolution in resolutions:
                self._next_event("resolution", resolution)
            if alerts or resolutions:
                self._next_event("active", {"activeFindings": active_public})
            self.busy = False
            await self.emit_status()
            return {
                "analysisId": analysis_id,
                "analysis": analysis,
                "latencyMs": latency_ms,
                "totalLatencyMs": total_ms,
                "model": entry["model"],
                "activeFindings": active_public,
                "entry": entry,
            }
        finally:
            self.busy = False

    # ------------------------------------------------------------ de-duplication
    def _new_finding_id(self) -> str:
        while True:
            self._finding_counter += 1
            candidate = f"finding_{self._finding_counter:03d}"
            if not any(item.get("id") == candidate for item in self.active) and not any(
                item.get("id") == candidate for item in self.resolved
            ):
                return candidate

    def _apply_findings(
        self,
        analysis: dict,
        kind: str,
        timestamp: str,
        analysis_id: str,
    ) -> tuple[list[dict], list[dict]]:
        """Match findings against active issues; emit alerts only on transitions.

        Returns (alerts, resolutions) where the entries are already full event
        payloads (without the common event envelope).
        """
        now = self._now()
        alerts: list[dict] = []
        resolutions: list[dict] = []
        matched_ids: set[str] = set()

        for candidate in analysis.get("findings", []):
            if candidate.get("severity") not in ANOMALY_SEVERITIES:
                continue
            best: dict | None = None
            best_score = 0.0
            for active in self.active:
                score = match_score(active, candidate)
                if score > best_score:
                    best, best_score = active, score
            if best is not None and best_score > 0:
                best.update(
                    {
                        "title": candidate["title"],
                        "detail": candidate["detail"],
                        "severity": candidate["severity"],
                        "confidence": candidate["confidence"],
                        "bbox": candidate["bbox"],
                        "evidence": candidate["evidence"],
                        "recommendation": candidate["recommendation"],
                        "lastSeen": timestamp,
                        "_lastSeenEpoch": now,
                        "_misses": 0,
                        "_analysisId": analysis_id,
                        "_source": kind,
                    }
                )
                matched_ids.add(best["id"])
                continue

            # Re-open a recently resolved issue instead of alerting twice for the
            # same problem with a new id.
            resolved_match: dict | None = None
            best_resolved_score = 0.0
            for item in self.resolved:
                if now - item.get("_resolvedEpoch", 0) > self.settings.reopen_window:
                    continue
                score = match_score(item, candidate)
                if score > best_resolved_score:
                    resolved_match, best_resolved_score = item, score
            if resolved_match is not None and best_resolved_score > 0:
                self.resolved.remove(resolved_match)
                resolved_match.update(
                    {
                        "title": candidate["title"],
                        "detail": candidate["detail"],
                        "severity": candidate["severity"],
                        "confidence": candidate["confidence"],
                        "bbox": candidate["bbox"],
                        "evidence": candidate["evidence"],
                        "recommendation": candidate["recommendation"],
                        "lastSeen": timestamp,
                        "_lastSeenEpoch": now,
                        "_misses": 0,
                        "_analysisId": analysis_id,
                        "_source": kind,
                    }
                )
                resolved_match.pop("_resolvedEpoch", None)
                self.active.append(resolved_match)
                matched_ids.add(resolved_match["id"])
                self.stats["alerts"] += 1
                alerts.append(
                    {
                        "finding": _public_finding(resolved_match),
                        "status": "reopened",
                        "analysisId": analysis_id,
                        "timestamp": timestamp,
                    }
                )
                continue

            finding = {
                "id": self._new_finding_id(),
                "title": candidate["title"],
                "detail": candidate["detail"],
                "severity": candidate["severity"],
                "confidence": candidate["confidence"],
                "bbox": candidate["bbox"],
                "evidence": candidate["evidence"],
                "recommendation": candidate["recommendation"],
                "firstSeen": timestamp,
                "lastSeen": timestamp,
                "status": "active",
                "_firstSeenEpoch": now,
                "_lastSeenEpoch": now,
                "_misses": 0,
                "_analysisId": analysis_id,
                "_source": kind,
            }
            self.active.append(finding)
            matched_ids.add(finding["id"])
            self.stats["alerts"] += 1
            alerts.append(
                {
                    "finding": _public_finding(finding),
                    "status": "new",
                    "analysisId": analysis_id,
                    "timestamp": timestamp,
                }
            )

        if kind in ("monitor", "video"):
            # Only continuous monitoring/video passes may age out active issues.
            # A user question about one component must not clear unrelated alerts.
            for active in list(self.active):
                if active["id"] in matched_ids:
                    continue
                active["_misses"] = active.get("_misses", 0) + 1
                if active["_misses"] >= self.settings.resolve_after_misses:
                    self.active.remove(active)
                    active["_resolvedEpoch"] = now
                    active["status"] = "resolved"
                    self.resolved.append(active)
                    resolutions.append(
                        {
                            "findingId": active["id"],
                            "title": active["title"],
                            "severity": active.get("severity", "low"),
                            "status": "resolved",
                            "analysisId": analysis_id,
                            "timestamp": timestamp,
                        }
                    )
        # Bound the resolved cache.
        while len(self.resolved) > 50:
            self.resolved.pop(0)
        return alerts, resolutions

    # --------------------------------------------------------------------- state
    def state(self) -> dict:
        now_ms = int(self._now() * 1000)
        return {
            "sessionId": self.id,
            "monitor": self.monitor_enabled,
            "busy": self.busy,
            "questionInflight": self._question_inflight,
            "videoInflight": self._video_inflight,
            "activeFindings": [_public_finding(item) for item in self.active],
            "history": list(self.analysis_history),
            "latestFrame": self.latest_frame.public(now_ms) if self.latest_frame else None,
            "hardware": dict(self.hardware),
            "lastError": self.last_error or None,
            "stats": dict(self.stats),
            "config": {
                "monitorIntervalMs": int(self.settings.monitor_interval * 1000),
                "snapshotIntervalMs": int(self.settings.snapshot_interval * 1000),
                "monitorModel": self.settings.monitor_model,
                "questionModel": self.settings.question_model,
                "videoModel": self.settings.video_model,
                "liveClipSeconds": self.settings.live_clip_seconds,
                "liveFps": self.settings.live_fps,
                "resolveAfterMisses": self.settings.resolve_after_misses,
            },
        }

    async def close(self) -> None:
        if self._closed:
            return
        self._closed = True
        self.monitor_enabled = False
        task = self._monitor_task
        self._monitor_task = None
        if task and not task.done():
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await task
        for queue in list(self.subscribers):
            with contextlib.suppress(asyncio.QueueFull):
                queue.put_nowait(None)
        self.subscribers.clear()


class SessionManager:
    def __init__(self, settings: Settings, gateway: ModelGateway, telemetry: Telemetry):
        self.settings = settings
        self.gateway = gateway
        self.telemetry = telemetry
        self.sessions: dict[str, CameraSession] = {}
        self._reaper: asyncio.Task | None = None

    def start(self) -> None:
        if self._reaper is None or self._reaper.done():
            self._reaper = asyncio.create_task(self._reap_loop(), name="vision-reaper")

    async def stop(self) -> None:
        if self._reaper and not self._reaper.done():
            self._reaper.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self._reaper
        for session in list(self.sessions.values()):
            await session.close()
        self.sessions.clear()

    async def _reap_loop(self) -> None:
        try:
            while True:
                await asyncio.sleep(30)
                now = time.time()
                for session_id, session in list(self.sessions.items()):
                    if now - session.last_activity > self.settings.session_idle_ttl:
                        await session.close()
                        self.sessions.pop(session_id, None)
                        logger.info("reaped idle vision session %s", session_id)
        except asyncio.CancelledError:
            pass

    def create(self, *, hardware: dict | None = None, hardware_provider=None) -> CameraSession:
        if len(self.sessions) >= self.settings.max_sessions:
            # Try to reclaim the least recently used idle session.
            idle = min(self.sessions.values(), key=lambda item: item.last_activity)
            if time.time() - idle.last_activity > 60 and not idle.busy:
                self.sessions.pop(idle.id, None)
                asyncio.create_task(idle.close())
            else:
                raise SessionBusy("摄像头会话数量已达上限")
        session_id = secrets.token_urlsafe(12)
        session = CameraSession(
            session_id,
            self.settings,
            self.gateway,
            self.telemetry,
            hardware_provider=hardware_provider,
        )
        if isinstance(hardware, dict):
            session.hardware = CameraSession._sanitize_hardware(hardware)
        self.sessions[session_id] = session
        return session

    def get(self, session_id: str) -> CameraSession:
        session = self.sessions.get(session_id)
        if session is None:
            raise SessionNotFound("摄像头会话不存在或已结束")
        return session

    async def remove(self, session_id: str) -> None:
        session = self.sessions.pop(session_id, None)
        if session is not None:
            await session.close()
