"""Validation and normalisation of visual analysis payloads.

The browser must never draw findings straight from model text.  Every model
response goes through these functions first.  Coordinates are normalised to
0..1000 with the origin at the top-left of the snapshot image.
"""
from __future__ import annotations

import json
import re
from difflib import SequenceMatcher
from typing import Any

SEVERITIES = ("info", "low", "medium", "high")
ANOMALY_SEVERITIES = frozenset(("low", "medium", "high"))
MAX_FINDINGS = 20
MAX_OBSERVATIONS = 30
MAX_TEXT = 1200


class AnalysisValidationError(ValueError):
    """Raised when a model reply cannot be turned into a safe analysis object."""


def _clip_text(value: Any, limit: int = MAX_TEXT) -> str:
    if isinstance(value, str):
        text = value.strip()
    elif value is None:
        text = ""
    elif isinstance(value, (int, float, bool)):
        text = str(value)
    else:
        text = ""
    return text[:limit]


def _strip_fences(text: str) -> str:
    cleaned = text.strip()
    if cleaned.startswith("```"):
        cleaned = re.sub(r"^```[A-Za-z0-9_-]*\s*", "", cleaned)
        cleaned = re.sub(r"\s*```\s*$", "", cleaned)
    return cleaned.strip()


def _repair_json_text(text: str) -> str:
    """Apply conservative, syntax-only fixes for minor 1B-model JSON glitches."""
    repaired = text.replace("“", '"').replace("”", '"')
    # Remove trailing commas before closing braces/brackets.
    repaired = re.sub(r",\s*([}\]])", r"\1", repaired)
    # Insert missing commas between newline-separated JSON values/fields.
    repaired = re.sub(
        r'([}\]"]|\btrue\b|\bfalse\b|\bnull\b|-?\d+(?:\.\d+)?)\s*\n(\s*(?:"|{|\[))',
        r"\1,\n\2",
        repaired,
    )
    # Remove any newly created trailing commas just in case.
    repaired = re.sub(r",\s*([}\]])", r"\1", repaired)
    return repaired


def parse_model_json(content: Any) -> Any:
    """Extract the JSON object from a model reply.

    The model is asked for JSON only, but models occasionally wrap the object
    in prose or Markdown fences or drop a comma between lines.  We only accept
    a single, complete JSON object after conservative syntax-only repair.
    """
    if isinstance(content, (dict, list)):
        return content
    if not isinstance(content, str):
        raise AnalysisValidationError("模型返回内容不是文本")
    cleaned = _strip_fences(content)
    if not cleaned:
        raise AnalysisValidationError("模型返回为空")
    candidates = [cleaned]
    start, end = cleaned.find("{"), cleaned.rfind("}")
    if start >= 0 and end > start:
        candidates.append(cleaned[start : end + 1])
    for extra in list(candidates):
        repaired = _repair_json_text(extra)
        if repaired != extra:
            candidates.append(repaired)
    last_error: Exception | None = None
    for candidate in candidates:
        try:
            value = json.loads(candidate)
        except (ValueError, TypeError) as exc:  # pragma: no cover - message differs by Python
            last_error = exc
            continue
        if isinstance(value, dict):
            return value
    raise AnalysisValidationError(f"模型返回不是合法 JSON 对象：{last_error}")


def clamp_bbox(value: Any) -> dict | None:
    """Return a 0..1000 bbox or ``None`` when it cannot be trusted."""
    if not isinstance(value, dict):
        return None
    numbers: dict[str, float] = {}
    for key in ("x", "y", "width", "height"):
        raw = value.get(key)
        if isinstance(raw, bool) or not isinstance(raw, (int, float)):
            return None
        number = float(raw)
        if number != number or number in (float("inf"), float("-inf")):
            return None
        numbers[key] = number
    x, y, width, height = (numbers["x"], numbers["y"], numbers["width"], numbers["height"])
    if width <= 0 or height <= 0:
        return None
    x0 = max(0.0, min(1000.0, x))
    y0 = max(0.0, min(1000.0, y))
    x1 = max(0.0, min(1000.0, x + width))
    y1 = max(0.0, min(1000.0, y + height))
    if x1 - x0 <= 0 or y1 - y0 <= 0:
        return None
    return {
        "x": round(x0, 2),
        "y": round(y0, 2),
        "width": round(x1 - x0, 2),
        "height": round(y1 - y0, 2),
    }


def _normalize_observations(value: Any) -> list[str]:
    if not isinstance(value, list):
        return []
    observations: list[str] = []
    for item in value[:MAX_OBSERVATIONS]:
        if isinstance(item, str):
            text = _clip_text(item, 300)
        elif isinstance(item, dict):
            text = _clip_text(
                item.get("text") or item.get("description") or item.get("title") or "", 300
            )
        else:
            text = ""
        if text:
            observations.append(text)
    return observations


def normalize_analysis(raw: Any, *, source: str = "monitor") -> dict:
    """Validate a raw model object and return the canonical analysis shape.

    Invalid findings are dropped (and noted in ``limitations``) so malformed
    boxes can never reach the canvas.  A reply without a usable top-level
    structure raises :class:`AnalysisValidationError`.
    """
    if not isinstance(raw, dict):
        raise AnalysisValidationError("分析结果不是 JSON 对象")
    raw_type = raw.get("type")
    if raw_type is not None and raw_type != "analysis":
        raise AnalysisValidationError("分析结果 type 必须为 analysis")

    summary = _clip_text(raw.get("summary"), 2000)
    if not summary:
        raise AnalysisValidationError("分析结果缺少 summary")
    raw_findings = raw.get("findings", [])
    if not isinstance(raw_findings, list):
        raise AnalysisValidationError("分析结果 findings 必须是数组")

    limitations = []
    raw_limitations = raw.get("limitations", [])
    if isinstance(raw_limitations, list):
        limitations = [_clip_text(item, 300) for item in raw_limitations if _clip_text(item, 300)]
    elif isinstance(raw_limitations, str) and raw_limitations.strip():
        limitations = [_clip_text(raw_limitations, 300)]
    limitations = limitations[:20]

    findings: list[dict] = []
    seen_ids: set[str] = set()
    dropped = 0
    for index, item in enumerate(raw_findings[:MAX_FINDINGS]):
        normalized = _normalize_finding(item, index, seen_ids)
        if normalized is None:
            dropped += 1
            continue
        findings.append(normalized)
    if dropped:
        limitations.append(f"后端校验丢弃了 {dropped} 条结构无效的发现。")
    if len(raw_findings) > MAX_FINDINGS:
        limitations.append(f"findings 超过 {MAX_FINDINGS} 条，已截断。")

    return {
        "type": "analysis",
        "summary": summary,
        "observations": _normalize_observations(raw.get("observations")),
        "findings": findings,
        "limitations": limitations,
    }


def _normalize_finding(item: Any, index: int, seen_ids: set[str]) -> dict | None:
    if not isinstance(item, dict):
        return None
    title = _clip_text(item.get("title"), 200)
    detail = _clip_text(item.get("detail"), 1000)
    if not title or not detail:
        return None
    severity = item.get("severity")
    if not isinstance(severity, str):
        return None
    severity = severity.strip().lower()
    if severity not in SEVERITIES:
        return None

    confidence_raw = item.get("confidence")
    if isinstance(confidence_raw, bool) or not isinstance(confidence_raw, (int, float)):
        confidence = 0.5
    else:
        confidence = float(confidence_raw)
        if confidence != confidence:  # NaN
            confidence = 0.5
        confidence = max(0.0, min(1.0, confidence))
    confidence = round(confidence, 3)

    finding_id = _clip_text(item.get("id"), 80)
    if not re.fullmatch(r"[A-Za-z0-9_.-]{1,80}", finding_id or ""):
        finding_id = f"finding_{index + 1:03d}"
    while finding_id in seen_ids:
        finding_id = f"finding_{index + 1:03d}_{len(seen_ids)}"
    seen_ids.add(finding_id)

    return {
        "id": finding_id,
        "title": title,
        "detail": detail,
        "severity": severity,
        "confidence": confidence,
        "bbox": clamp_bbox(item.get("bbox")),
        "evidence": _clip_text(item.get("evidence"), 600),
        "recommendation": _clip_text(item.get("recommendation"), 600),
    }


# ---------------------------------------------------------------------------
# Matching helpers used by the continuous-monitor de-duplication layer
# ---------------------------------------------------------------------------

def _normalize_title(title: str) -> str:
    return re.sub(r"[\s\u3000，。、；：！？,.;:!?\"'“”‘’()（）\[\]【】<>《》\-_/]+", "", title.lower())


def _bigrams(text: str) -> set[str]:
    if len(text) < 2:
        return {text} if text else set()
    return {text[i : i + 2] for i in range(len(text) - 1)}


def title_similarity(left: str, right: str) -> float:
    a, b = _normalize_title(left), _normalize_title(right)
    if not a or not b:
        return 0.0
    if a == b:
        return 1.0
    shorter, longer = sorted((a, b), key=len)
    if len(shorter) >= 3 and shorter in longer:
        return 0.85
    ga, gb = _bigrams(a), _bigrams(b)
    dice = 2 * len(ga & gb) / (len(ga) + len(gb)) if ga or gb else 0.0
    ratio = SequenceMatcher(None, a, b).ratio()
    return max(dice, ratio)


def bbox_iou(left: dict | None, right: dict | None) -> float:
    if not left or not right:
        return 0.0
    lx0, ly0 = left["x"], left["y"]
    lx1, ly1 = lx0 + left["width"], ly0 + left["height"]
    rx0, ry0 = right["x"], right["y"]
    rx1, ry1 = rx0 + right["width"], ry0 + right["height"]
    ix0, iy0 = max(lx0, rx0), max(ly0, ry0)
    ix1, iy1 = min(lx1, rx1), min(ly1, ry1)
    iw, ih = max(0.0, ix1 - ix0), max(0.0, iy1 - iy0)
    intersection = iw * ih
    if intersection <= 0:
        return 0.0
    union = left["width"] * left["height"] + right["width"] * right["height"] - intersection
    return max(0.0, min(1.0, intersection / union)) if union else 0.0


def bbox_center_distance(left: dict | None, right: dict | None) -> float:
    if not left or not right:
        return 1.0
    lx, ly = left["x"] + left["width"] / 2, left["y"] + left["height"] / 2
    rx, ry = right["x"] + right["width"] / 2, right["y"] + right["height"] / 2
    return (((lx - rx) ** 2 + (ly - ry) ** 2) ** 0.5) / 1414.21356


def match_score(active: dict, candidate: dict) -> float:
    """How likely two findings describe the same real-world issue."""
    title = title_similarity(active.get("title", ""), candidate.get("title", ""))
    iou = bbox_iou(active.get("bbox"), candidate.get("bbox"))
    distance = bbox_center_distance(active.get("bbox"), candidate.get("bbox"))
    both_boxes = bool(active.get("bbox") and candidate.get("bbox"))
    # A stable, strongly overlapping box is the strongest signal that two
    # differently-worded reports describe the same physical issue.
    if iou >= 0.55:
        return 0.7 + 0.3 * iou
    if title >= 0.85:
        return title
    if title >= 0.62 and (iou >= 0.1 or (not both_boxes) or distance <= 0.3):
        return title + 0.1 * iou
    if iou >= 0.3 and title >= 0.35:
        return 0.4 + 0.4 * iou + 0.2 * title
    if iou >= 0.45 and title >= 0.4:
        return title + 0.2 * iou
    return 0.0
