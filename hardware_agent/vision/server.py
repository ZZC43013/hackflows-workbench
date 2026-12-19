"""aiohttp application for Cloud Vision Expert.

Run with::

    python -m vision.server

Endpoints (same-origin, local only by default):
    GET  /vision                              browser console
    GET  /api/vision/config                   safe public config
    GET  /api/hardware                        DM40A meter context proxy
    GET  /api/vision/health
    GET  /api/vision/metrics                  latency / status counters
    POST /api/vision/sessions                 create a camera+analysis session
    GET  /api/vision/sessions/{id}/state
    DELETE /api/vision/sessions/{id}
    POST /api/vision/sessions/{id}/frame      latest snapshot (frames overwrite)
    POST /api/vision/sessions/{id}/monitor    enable/disable continuous monitor
    POST /api/vision/sessions/{id}/ask        immediate fine-grained question
    POST /api/vision/sessions/{id}/live-video short live clip -> MiniCPM video analysis
    GET  /api/vision/sessions/{id}/events     SSE stream of analysis/alerts
    POST /api/vision/test/connectivity        text-only MiniCPM connectivity test
"""
from __future__ import annotations

import asyncio
import base64
import binascii
import json
import logging
import logging.handlers
import re
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import aiohttp
from aiohttp import web

from .config import ROOT, Settings
from .monitor import (
    NoFrameError,
    SessionBusy,
    SessionManager,
    SessionNotFound,
)
from .protocol import AnalysisValidationError
from .model_client import (
    BusyError,
    ConfigurationError,
    ModelGateway,
    Telemetry,
    UpstreamError,
    redact,
)

STATIC_DIR = Path(__file__).resolve().parent / "static"
API_PREFIX = "/api/"
IMAGE_TYPES = {
    "image/jpeg": (b"\xff\xd8\xff",),
    "image/png": (b"\x89PNG\r\n\x1a\n",),
    "image/webp": (b"RIFF",),
}
VIDEO_TYPES = {
    "video/mp4": (b"ftyp",),
    "video/webm": (b"\x1aE\xdf\xa3",),
}


class ApiError(Exception):
    def __init__(self, message: str, status: int = 400, code: str = "bad_request"):
        super().__init__(message)
        self.message = message
        self.status = status
        self.code = code


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds")


def configure_logging(settings: Settings) -> None:
    logger = logging.getLogger("cloudvision")
    logger.setLevel(logging.INFO)
    if any(getattr(handler, "_vision_handler", False) for handler in logger.handlers):
        return
    try:
        settings.log_path.parent.mkdir(parents=True, exist_ok=True)
        file_handler = logging.handlers.RotatingFileHandler(
            settings.log_path, maxBytes=2_000_000, backupCount=3, encoding="utf-8"
        )
        file_handler._vision_handler = True  # type: ignore[attr-defined]
        file_handler.setFormatter(
            logging.Formatter("%(asctime)s %(levelname)s %(name)s %(message)s")
        )
        logger.addHandler(file_handler)
    except OSError:
        pass
    stream_handler = logging.StreamHandler()
    stream_handler._vision_handler = True  # type: ignore[attr-defined]
    stream_handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(message)s"))
    logger.addHandler(stream_handler)


def _decode_data_url(value: str) -> tuple[str, bytes]:
    if not isinstance(value, str) or not value:
        raise ApiError("缺少画面数据 image")
    if len(value) > 40_000_000:
        raise ApiError("画面数据过大", 413, "payload_too_large")
    if value.startswith("data:"):
        header, sep, payload = value.partition(",")
        if not sep or ";base64" not in header:
            raise ApiError("画面 data URL 必须使用 base64")
        mime = header[5:].split(";", 1)[0].strip().lower()
        if mime == "image/jpg":
            mime = "image/jpeg"
        if mime not in IMAGE_TYPES:
            raise ApiError("仅支持 JPEG/PNG/WebP 截图")
        try:
            raw = base64.b64decode(payload, validate=True)
        except (binascii.Error, ValueError) as exc:
            raise ApiError("画面 base64 解码失败") from exc
    else:
        mime = "image/jpeg"
        try:
            raw = base64.b64decode(value, validate=True)
        except (binascii.Error, ValueError) as exc:
            raise ApiError("画面 base64 解码失败") from exc
    return mime, raw


def decode_image(payload: dict, settings: Settings) -> tuple[str, bytes, int | None, int | None]:
    image = payload.get("image")
    if not isinstance(image, str) or not image:
        raise ApiError("缺少画面数据 image")
    raw_input = image
    # Guard before allocating the decoded bytes.
    if len(raw_input) > int(settings.max_frame_bytes * 1.5) + 200:
        raise ApiError("画面过大", 413, "payload_too_large")
    mime, raw = _decode_data_url(image)
    declared = payload.get("mime")
    if isinstance(declared, str) and declared.lower() in IMAGE_TYPES and not image.startswith("data:"):
        mime = declared.lower()
    if len(raw) > settings.max_frame_bytes:
        raise ApiError("画面过大", 413, "payload_too_large")
    if not raw:
        raise ApiError("画面为空")
    magic_ok = False
    for magic in IMAGE_TYPES.get(mime, ()):
        if raw.startswith(magic):
            magic_ok = True
            break
    if mime == "image/webp" and not (raw[:4] == b"RIFF" and raw[8:12] == b"WEBP"):
        magic_ok = False
    if not magic_ok:
        raise ApiError("画面内容与声明的图片格式不匹配")
    width = payload.get("width")
    height = payload.get("height")
    width = int(width) if isinstance(width, (int, float)) and not isinstance(width, bool) else None
    height = int(height) if isinstance(height, (int, float)) and not isinstance(height, bool) else None
    if width is not None:
        width = max(0, min(20000, width))
    if height is not None:
        height = max(0, min(20000, height))
    return mime, raw, width, height


def decode_video(payload: dict, settings: Settings) -> tuple[str, bytes, int, int | None, int | None]:
    video = payload.get("video")
    if not isinstance(video, str) or not video:
        raise ApiError("缺少视频片段 video")
    if len(video) > int(settings.max_video_bytes * 1.5) + 200:
        raise ApiError("视频片段过大", 413, "payload_too_large")
    if video.startswith("data:"):
        header, sep, body = video.partition(",")
        if not sep or ";base64" not in header:
            raise ApiError("视频 data URL 必须使用 base64")
        mime = header[5:].split(";", 1)[0].strip().lower()
        try:
            raw = base64.b64decode(body, validate=True)
        except (binascii.Error, ValueError) as exc:
            raise ApiError("视频 base64 解码失败") from exc
    else:
        mime = str(payload.get("mime") or "video/mp4").lower()
        try:
            raw = base64.b64decode(video, validate=True)
        except (binascii.Error, ValueError) as exc:
            raise ApiError("视频 base64 解码失败") from exc
    if mime not in VIDEO_TYPES:
        raise ApiError("仅支持 MP4/WebM 视频片段")
    if not raw or len(raw) > settings.max_video_bytes:
        raise ApiError("视频片段过大或为空", 413, "payload_too_large")
    magic_ok = False
    for magic in VIDEO_TYPES.get(mime, ()):
        if mime.startswith("video/mp4"):
            magic_ok = len(raw) >= 8 and raw[4:8] == magic
        else:
            magic_ok = raw.startswith(magic)
        if magic_ok:
            break
    if not magic_ok:
        raise ApiError("视频内容与声明的格式不匹配")
    duration = payload.get("durationMs")
    duration_ms = int(duration) if isinstance(duration, (int, float)) and not isinstance(duration, bool) else 0
    duration_ms = max(0, min(15000, duration_ms))
    width = payload.get("width")
    height = payload.get("height")
    width = int(width) if isinstance(width, (int, float)) and not isinstance(width, bool) else None
    height = int(height) if isinstance(height, (int, float)) and not isinstance(height, bool) else None
    width = max(0, min(20000, width)) if width is not None else None
    height = max(0, min(20000, height)) if height is not None else None
    return mime, raw, duration_ms, width, height


def _parse_captured_at(value: Any) -> int | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        candidate = int(value)
        # Accept seconds or milliseconds.
        if candidate < 10_000_000_000:
            candidate *= 1000
        return candidate if candidate > 0 else None
    if isinstance(value, str):
        text = value.strip()
        if text.endswith("Z"):
            text = text[:-1] + "+00:00"
        try:
            dt = datetime.fromisoformat(text)
        except ValueError:
            return None
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return int(dt.timestamp() * 1000)
    return None


def _wire_hardware(hardware: dict | None) -> dict | None:
    if not isinstance(hardware, dict):
        return None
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
    return {key: hardware[key] for key in allowed if key in hardware}


async def fetch_dm40_state(settings: Settings, http: aiohttp.ClientSession) -> dict | None:
    try:
        timeout = aiohttp.ClientTimeout(total=2.0, sock_connect=1.0)
        async with http.get(settings.dm40_url.rstrip("/") + "/api/dm40/status", timeout=timeout) as response:
            if response.status != 200:
                return None
            data = await response.json(content_type=None)
            return data if isinstance(data, dict) and data else None
    except (aiohttp.ClientError, asyncio.TimeoutError, ValueError):
        return None


def create_app(settings: Settings | None = None) -> web.Application:
    settings = settings or Settings.from_env()
    telemetry = Telemetry()
    state: dict[str, Any] = {
        "settings": settings,
        "telemetry": telemetry,
        "http": None,
        "gateway": None,
        "manager": None,
    }

    @web.middleware
    async def security_and_errors(request: web.Request, handler):
        if request.method in ("POST", "PUT", "PATCH", "DELETE"):
            origin = request.headers.get("Origin")
            if origin:
                allowed = {f"http://{request.host}", f"https://{request.host}"}
                if origin not in allowed:
                    return _json_error("拒绝跨站请求", 403, "forbidden_origin")
        try:
            response = await handler(request)
        except ApiError as exc:
            response = _json_error(exc.message, exc.status, exc.code)
        except web.HTTPException:
            raise
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("Referrer-Policy", "no-referrer")
        response.headers.setdefault("X-Frame-Options", "SAMEORIGIN")
        if request.path.startswith(API_PREFIX):
            response.headers.setdefault("Cache-Control", "no-store")
        return response

    app = web.Application(client_max_size=12 * 1024 * 1024, middlewares=[security_and_errors])

    async def on_startup(application: web.Application) -> None:
        http = aiohttp.ClientSession(
            timeout=aiohttp.ClientTimeout(total=None, sock_connect=10, sock_read=None)
        )
        gateway = ModelGateway(settings, http, telemetry)

        async def hardware_provider() -> dict | None:
            return await fetch_dm40_state(settings, http)

        manager = SessionManager(settings, gateway, telemetry)
        manager.start()
        state.update(http=http, gateway=gateway, manager=manager)
        state["hardware_provider"] = hardware_provider

    async def on_cleanup(application: web.Application) -> None:
        manager: SessionManager | None = state.get("manager")
        if manager:
            await manager.stop()
        http: aiohttp.ClientSession | None = state.get("http")
        if http:
            await http.close()
        state.update(http=None, gateway=None, manager=None)

    app.on_startup.append(on_startup)
    app.on_cleanup.append(on_cleanup)

    def manager() -> SessionManager:
        value: SessionManager | None = state.get("manager")
        if value is None:
            raise ApiError("服务尚未就绪", 503, "not_ready")
        return value

    def gateway() -> ModelGateway:
        value: ModelGateway | None = state.get("gateway")
        if value is None:
            raise ApiError("服务尚未就绪", 503, "not_ready")
        return value

    async def read_json(request: web.Request) -> dict:
        if not request.can_read_body:
            return {}
        try:
            payload = await request.json()
        except (ValueError, TypeError) as exc:
            raise ApiError("请求体必须是合法 JSON") from exc
        if not isinstance(payload, dict):
            raise ApiError("请求体必须是 JSON 对象")
        return payload

    async def get_session(request: web.Request):
        session_id = request.match_info["sid"]
        if not re.fullmatch(r"[A-Za-z0-9_-]{8,80}", session_id):
            raise ApiError("会话 ID 无效", 404, "not_found")
        try:
            return manager().get(session_id)
        except SessionNotFound as exc:
            raise ApiError(str(exc), 404, "not_found") from exc

    # ----------------------------------------------------------------- static
    async def root(request: web.Request) -> web.StreamResponse:
        # The standalone Qwen/WebRTC console was retired.  The workbench at
        # :8765 hosts the integrated MiniCPM screenshot + live-video analysis.
        raise web.HTTPFound(settings.workbench_url)

    async def vision_page(request: web.Request) -> web.StreamResponse:
        raise web.HTTPFound(settings.workbench_url)

    async def vision_asset(request: web.Request) -> web.StreamResponse:
        name = request.match_info["name"]
        if Path(name).name != name or name.startswith("."):
            raise web.HTTPNotFound()
        target = STATIC_DIR / name
        if not target.is_file() or target.suffix.lower() not in {
            ".js",
            ".mjs",
            ".css",
            ".svg",
            ".png",
            ".jpg",
            ".jpeg",
            ".ico",
        }:
            raise web.HTTPNotFound()
        content_type = None
        if target.suffix.lower() in (".js", ".mjs"):
            content_type = "text/javascript; charset=utf-8"
        elif target.suffix.lower() == ".css":
            content_type = "text/css; charset=utf-8"
        return web.FileResponse(
            target,
            headers={"Cache-Control": "no-store", **({"Content-Type": content_type} if content_type else {})},
        )

    # --------------------------------------------------------------- meta APIs
    async def config_route(request: web.Request) -> web.Response:
        public = settings.public_config()
        public.update(
            {
                "ok": True,
                "camera": {
                    "adapters": ["local", "display-capture"],
                    "existingVendorCamera": "iframe 跨域无法直接复用轨道；可用“复用现有视频页”屏幕捕获",
                },
                "limits": {
                    "maxSessions": settings.max_sessions,
                    "maxConcurrency": settings.max_concurrency,
                    "maxFrameBytes": settings.max_frame_bytes,
                    "maxVideoBytes": settings.max_video_bytes,
                },
            }
        )
        return web.json_response(public)

    async def health_route(request: web.Request) -> web.Response:
        return web.json_response(
            {
                "ok": True,
                "configured": settings.configured,
                "provider": "ModelBest",
                "models": {
                    "monitor": settings.monitor_model,
                    "question": settings.question_model,
                    "video": settings.video_model,
                },
                "sessions": len(manager().sessions) if state.get("manager") else 0,
                "time": _now_iso(),
            }
        )

    async def hardware_route(request: web.Request) -> web.Response:
        http = state.get("http")
        meter = await fetch_dm40_state(settings, http) if http else None
        if not meter:
            return web.json_response({"ok": True, "available": False, "state": None})
        meter = dict(meter)
        meter["available"] = True
        return web.json_response({"ok": True, "available": True, "state": meter})

    async def metrics_route(request: web.Request) -> web.Response:
        snapshot = telemetry.snapshot()
        mgr = state.get("manager")
        snapshot["sessions"] = (
            [
                {
                    "sessionId": item.id,
                    "monitor": item.monitor_enabled,
                    "busy": item.busy,
                    "activeFindings": len(item.active),
                    "stats": dict(item.stats),
                    "ageSeconds": round(time.time() - item.last_activity, 1),
                }
                for item in mgr.sessions.values()
            ]
            if mgr
            else []
        )
        snapshot["configured"] = settings.configured
        return web.json_response(snapshot)

    async def connectivity_route(request: web.Request) -> web.Response:
        try:
            result = await gateway().ping()
        except ConfigurationError as exc:
            raise ApiError(str(exc), 503, "not_configured") from exc
        except BusyError as exc:
            raise ApiError(str(exc), 503, "busy") from exc
        except UpstreamError as exc:
            raise ApiError(str(exc), 502, "upstream_error") from exc
        content = result.get("content", "")
        try:
            parsed = json.loads(content)
            json_valid = isinstance(parsed, dict)
        except (ValueError, TypeError):
            json_valid = False
        return web.json_response(
            {
                "ok": True,
                "apiReachable": True,
                "jsonMode": json_valid,
                "model": result.get("model"),
                "latencyMs": result.get("latencyMs"),
                "status": result.get("status"),
                "reply": redact(content, 200),
            }
        )

    # ------------------------------------------------------------- live video
    async def live_video_route(request: web.Request) -> web.Response:
        session = await get_session(request)
        payload = await read_json(request)
        mime, raw, duration_ms, width, height = decode_video(payload, settings)
        question = payload.get("question")
        if question is not None and not isinstance(question, str):
            raise ApiError("question 必须是字符串")
        try:
            result = await session.analyze_video(
                raw,
                mime,
                question=question,
                duration_ms=duration_ms,
                captured_at_ms=_parse_captured_at(payload.get("capturedAt")),
                width=width,
                height=height,
            )
        except AnalysisValidationError as exc:
            await session.emit_error(f"模型输出未通过结构校验：{exc}", context="video")
            raise ApiError(f"模型输出未通过结构校验：{exc}", 502, "invalid_analysis") from exc
        except ValueError as exc:
            raise ApiError(str(exc), 400, "bad_video") from exc
        except SessionBusy as exc:
            raise ApiError(str(exc), 429, "video_inflight") from exc
        except ConfigurationError as exc:
            await session.emit_error(str(exc), context="video")
            raise ApiError(str(exc), 503, "not_configured") from exc
        except BusyError as exc:
            await session.emit_error(str(exc), context="video")
            raise ApiError(str(exc), 503, "busy") from exc
        except UpstreamError as exc:
            await session.emit_error(str(exc), context="video")
            raise ApiError(str(exc), 502, "upstream_error") from exc
        except SessionNotFound as exc:
            raise ApiError(str(exc), 404, "not_found") from exc
        return web.json_response({"ok": True, **result})

    # ----------------------------------------------------------------- sessions
    async def create_session(request: web.Request) -> web.Response:
        payload = await read_json(request)
        try:
            session = manager().create(
                hardware=_wire_hardware(payload.get("hardware")),
                hardware_provider=state.get("hardware_provider"),
            )
        except SessionBusy as exc:
            raise ApiError(str(exc), 429, "too_many_sessions") from exc
        return web.json_response(
            {
                "ok": True,
                "sessionId": session.id,
                "config": {
                    "monitorIntervalMs": int(settings.monitor_interval * 1000),
                    "snapshotIntervalMs": int(settings.snapshot_interval * 1000),
                    "monitorModel": settings.monitor_model,
                    "questionModel": settings.question_model,
                    "videoModel": settings.video_model,
                    "liveClipSeconds": settings.live_clip_seconds,
                    "liveFps": settings.live_fps,
                    "maxQuestionChars": settings.max_question_chars,
                },
            },
            status=201,
        )

    async def session_state(request: web.Request) -> web.Response:
        session = await get_session(request)
        return web.json_response({"ok": True, **session.state()})

    async def delete_session(request: web.Request) -> web.Response:
        session = await get_session(request)
        session_id = session.id
        await manager().remove(session_id)
        return web.json_response({"ok": True, "sessionId": session_id})

    async def frame_route(request: web.Request) -> web.Response:
        session = await get_session(request)
        payload = await read_json(request)
        mime, raw, width, height = decode_image(payload, settings)
        frame = session.set_frame(
            raw,
            mime,
            captured_at_ms=_parse_captured_at(payload.get("capturedAt")),
            width=width,
            height=height,
            hardware=_wire_hardware(payload.get("hardware")),
        )
        return web.json_response({"ok": True, "seq": frame.seq, "latest": frame.public()})

    async def monitor_route(request: web.Request) -> web.Response:
        session = await get_session(request)
        payload = await read_json(request)
        enabled = payload.get("enabled")
        if not isinstance(enabled, bool):
            raise ApiError("enabled 必须是布尔值")
        await session.set_monitor(enabled)
        return web.json_response(
            {
                "ok": True,
                "monitor": session.monitor_enabled,
                "intervalMs": int(settings.monitor_interval * 1000),
                "snapshotIntervalMs": int(settings.snapshot_interval * 1000),
            }
        )

    async def ask_route(request: web.Request) -> web.Response:
        session = await get_session(request)
        payload = await read_json(request)
        question = payload.get("question")
        if not isinstance(question, str) or not question.strip():
            raise ApiError("question 不能为空")
        if "image" in payload:
            mime, raw, width, height = decode_image(payload, settings)
            session.set_frame(
                raw,
                mime,
                captured_at_ms=_parse_captured_at(payload.get("capturedAt")),
                width=width,
                height=height,
                hardware=_wire_hardware(payload.get("hardware")),
            )
        try:
            result = await session.ask(question)
        except AnalysisValidationError as exc:
            # Must be caught before ValueError: AnalysisValidationError subclasses it.
            await session.emit_error(f"模型输出未通过结构校验：{exc}", context="question")
            raise ApiError(f"模型输出未通过结构校验：{exc}", 502, "invalid_analysis") from exc
        except ValueError as exc:
            raise ApiError(str(exc), 400, "bad_question") from exc
        except NoFrameError as exc:
            raise ApiError(str(exc), 409, "no_frame") from exc
        except SessionBusy as exc:
            raise ApiError(str(exc), 429, "question_inflight") from exc
        except ConfigurationError as exc:
            await session.emit_error(str(exc), context="question")
            raise ApiError(str(exc), 503, "not_configured") from exc
        except BusyError as exc:
            await session.emit_error(str(exc), context="question")
            raise ApiError(str(exc), 503, "busy") from exc
        except UpstreamError as exc:
            await session.emit_error(str(exc), context="question")
            raise ApiError(str(exc), 502, "upstream_error") from exc
        except SessionNotFound as exc:
            raise ApiError(str(exc), 404, "not_found") from exc
        return web.json_response({"ok": True, **result})

    async def events_route(request: web.Request) -> web.StreamResponse:
        session = await get_session(request)
        last_id = 0
        raw_last = request.headers.get("Last-Event-ID") or request.query.get("lastEventId") or ""
        if raw_last.isdigit():
            last_id = int(raw_last)
        queue, backlog = session.subscribe()
        response = web.StreamResponse(
            status=200,
            headers={
                "Content-Type": "text/event-stream",
                "Cache-Control": "no-cache, no-transform",
                "Connection": "keep-alive",
                "X-Accel-Buffering": "no",
            },
        )
        await response.prepare(request)

        async def write_event(event: dict | None) -> bool:
            if event is None:
                return False
            if event.get("seq", 0) <= last_id:
                return True
            data = json.dumps(event, ensure_ascii=False, separators=(",", ":"))
            chunk = f"id: {event['seq']}\nevent: {event['type']}\ndata: {data}\n\n".encode("utf-8")
            await response.write(chunk)
            return True

        try:
            ready = {
                "seq": 0,
                "type": "ready",
                "sessionId": session.id,
                "timestamp": _now_iso(),
            }
            await response.write(
                (
                    "event: ready\ndata: "
                    + json.dumps(ready, ensure_ascii=False, separators=(",", ":"))
                    + "\n\n"
                ).encode("utf-8")
            )
            for event in backlog:
                if event.get("seq", 0) <= last_id:
                    continue
                if not await write_event(event):
                    break
            while True:
                try:
                    event = await asyncio.wait_for(queue.get(), timeout=15)
                except asyncio.TimeoutError:
                    await response.write(b": keepalive\n\n")
                    continue
                if event is None:
                    break
                if not await write_event(event):
                    break
        except (ConnectionResetError, asyncio.CancelledError):
            pass
        finally:
            session.unsubscribe(queue)
        return response

    # --------------------------------------------------------------- app routes
    app.router.add_get("/", root)
    app.router.add_get("/vision", vision_page)
    app.router.add_get("/assets/{name}", vision_asset)
    async def favicon(request: web.Request) -> web.Response:
        return web.Response(status=204)

    app.router.add_get("/favicon.ico", favicon)
    app.router.add_get("/api/vision/config", config_route)
    app.router.add_get("/api/vision/health", health_route)
    app.router.add_get("/api/vision/metrics", metrics_route)
    app.router.add_get("/api/hardware", hardware_route)
    app.router.add_post("/api/vision/test/connectivity", connectivity_route)
    app.router.add_post("/api/vision/sessions", create_session)
    app.router.add_get("/api/vision/sessions/{sid}/state", session_state)
    app.router.add_delete("/api/vision/sessions/{sid}", delete_session)
    app.router.add_post("/api/vision/sessions/{sid}/frame", frame_route)
    app.router.add_post("/api/vision/sessions/{sid}/monitor", monitor_route)
    app.router.add_post("/api/vision/sessions/{sid}/ask", ask_route)
    app.router.add_post("/api/vision/sessions/{sid}/live-video", live_video_route)
    app.router.add_get("/api/vision/sessions/{sid}/events", events_route)
    return app


def _json_error(message: str, status: int, code: str) -> web.Response:
    return web.json_response(
        {"ok": False, "error": message, "code": code},
        status=status,
        headers={"Cache-Control": "no-store"},
    )


async def main() -> None:
    settings = Settings.from_env()
    configure_logging(settings)
    app = create_app(settings)
    runner = web.AppRunner(app, access_log=None)
    await runner.setup()
    site = web.TCPSite(runner, settings.host, settings.port)
    await site.start()
    print(f"Cloud Vision Expert: http://localhost:{settings.port}/vision", flush=True)
    print(
        "MiniCPM configured: "
        + (
            "yes"
            if settings.configured
            else "NO (set MODELBEST_API_KEY in the server-side .env)"
        ),
        flush=True,
    )
    try:
        await asyncio.Event().wait()
    except (KeyboardInterrupt, asyncio.CancelledError):
        pass
    finally:
        await runner.cleanup()


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        pass
