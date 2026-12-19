"""Structured 3D board model extracted from the workbench's active EDA exports.

The browser 3D viewer uses ``exports/active`` (manifest + PCB netlist + PnP/BOM
+ 3D OBJ).  This module turns that design data into a compact structured board
map that MiniCPM-V can reason over.  Coordinates are the same millimetre
coordinates used by the exported 3D model, so a model-returned pin contact can
be enriched with an exact component/pin/net/3D position for later highlighting
in the 3D viewer.

This is *data*, not a second instruction channel: the map never contains free
text from the camera.
"""
from __future__ import annotations

import csv
import json
import math
import os
import re
import threading
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_EXPORTS = ROOT / "exports" / "active"

# Derived from the exported 3D OBJ for 主控板V1.0: the board substrate spans
# z≈-1.75 mm (bottom) to z≈0 mm (top).  Overridable for a different stack-up.
TOP_Z = 0.0
BOTTOM_Z = -1.75

_CACHE: dict[str, Any] = {"key": None, "model": None}
_CACHE_LOCK = threading.Lock()


def _exports_dir() -> Path:
    return Path(os.environ.get("VISION_BOARD_EXPORTS") or DEFAULT_EXPORTS)


def _read_text(path: Path) -> str:
    raw = path.read_bytes()
    if raw[:2] in (b"\xff\xfe", b"\xfe\xff"):
        return raw.decode("utf-16")
    return raw.decode("utf-8-sig")


def _read_csv_rows(path: Path) -> list[dict]:
    text = _read_text(path)
    lines = text.splitlines()
    if not lines:
        return []
    delimiter = "\t" if "\t" in lines[0] else ","
    return list(csv.DictReader(lines, delimiter=delimiter))


def _natural_key(value: str) -> list[Any]:
    return [int(part) if part.isdigit() else part for part in re.split(r"(\d+)", value or "")]


def _clean(value: Any, limit: int = 80) -> str:
    text = str(value or "").replace("|", "/").replace("\r", " ").replace("\n", " ").strip()
    return text[:limit]


def _side_of(component: dict, pnp_row: dict | None) -> str:
    if pnp_row:
        layer = str(pnp_row.get("Layer") or "").strip().upper()
        if layer in ("T", "B"):
            return layer
    return "T" if int(component.get("layer") or 1) == 1 else "B"


def _pin_z(layer: int, side: str, top_z: float, bottom_z: float) -> float:
    if layer == 1:
        return top_z
    if layer == 2:
        return bottom_z
    if layer == 12:  # through-hole: the lead spans both sides; use visible side
        return top_z if side == "T" else bottom_z
    return top_z


def _board_size_mm(info_path: Path) -> tuple[float, float] | None:
    try:
        text = _read_text(info_path)
    except OSError:
        return None
    match = re.search(r"板子尺寸[:：]\s*([\d.]+)\s*mil\s*x\s*([\d.]+)\s*mil", text, re.I)
    if not match:
        return None
    return round(float(match.group(1)) * 0.0254, 2), round(float(match.group(2)) * 0.0254, 2)


@dataclass(frozen=True)
class BoardPin:
    component: str
    pin: str
    net: str
    x: float
    y: float
    layer: int
    z: float
    side: str

    def public(self) -> dict:
        return {
            "component": self.component,
            "pin": self.pin,
            "net": self.net,
            "layer": self.layer,
            "side": self.side,
            "position3d": {"x": round(self.x, 3), "y": round(self.y, 3), "z": round(self.z, 3)},
        }


@dataclass
class BoardComponent:
    ref: str
    value: str
    footprint: str
    side: str
    x: float
    y: float
    rotation: float
    pins: list[BoardPin] = field(default_factory=list)


@dataclass
class BoardModel:
    name: str
    project: str
    exported_at: str
    units: str
    z_top: float
    z_bottom: float
    board_size_mm: tuple[float, float] | None
    components: dict[str, BoardComponent]
    pins: dict[tuple[str, str], list[BoardPin]]
    source: str
    _context_cache: str | None = field(default=None, repr=False)

    def context_text(self) -> str:
        if self._context_cache is not None:
            return self._context_cache
        self._context_cache = self.prompt_context()
        return self._context_cache

    def lookup(self, component: str, pin: str) -> list[BoardPin]:
        ref = (component or "").strip()
        pad = (pin or "").strip().rstrip("*")
        if not ref or not pad:
            return []
        exact = self.pins.get((ref, pad))
        if exact:
            return list(exact)
        upper_ref = ref.upper()
        upper_pad = pad.upper()
        for (candidate_ref, candidate_pad), values in self.pins.items():
            if candidate_ref.upper() == upper_ref and candidate_pad.upper() == upper_pad:
                return list(values)
        return []

    def lookup_net(self, component: str, net: str) -> list[BoardPin]:
        """Resolve a component-local net name to its pin(s).

        Small models sometimes put the net name (e.g. ``PE2``) in the pin field
        instead of the pad number.  If that string uniquely identifies a pin of
        the named component we can still produce canonical board data.
        """
        ref = (component or "").strip().upper()
        wanted = (net or "").strip().upper()
        if not ref or not wanted:
            return []
        component_data = next(
            (item for item in self.components.values() if item.ref.upper() == ref), None
        )
        if component_data is None:
            return []
        return [pin for pin in component_data.pins if pin.net.upper() == wanted]

    def prompt_context(self) -> str:
        lines: list[str] = []
        size_text = ""
        if self.board_size_mm:
            size_text = f"; board_size_mm={self.board_size_mm[0]}x{self.board_size_mm[1]}"
        lines.append("<board_model>")
        lines.append(
            f"board={_clean(self.name)}; project={_clean(self.project)}; export={_clean(self.exported_at)}; "
            f"units={_clean(self.units)}; top_z={self.z_top}; bottom_z={self.z_bottom}{size_text}; "
            f"components={len(self.components)}; pads={sum(len(c.pins) for c in self.components.values())}."
        )
        lines.append(
            "axes: x/y are the exported 3D-model board coordinates in mm; z is up; "
            "T=top side, B=bottom side; rotation in degrees. A pin marked * is a through-hole lead."
        )
        lines.append(
            "format: designator|value|footprint|side|center_x,center_y|rotation|pins:pad:net@pad_x,pad_y[;...]"
        )
        for component in sorted(self.components.values(), key=lambda item: _natural_key(item.ref)):
            pin_parts: list[str] = []
            for pin in sorted(component.pins, key=lambda item: _natural_key(item.pin)):
                marker = "*" if pin.layer == 12 else ""
                net = _clean(pin.net or "-", 80)
                pin_parts.append(f"{_clean(pin.pin, 20)}:{net}@{pin.x:.2f},{pin.y:.2f}{marker}")
            lines.append(
                f"{_clean(component.ref)}|{_clean(component.value)}|{_clean(component.footprint)}|"
                f"{component.side}|{component.x:.2f},{component.y:.2f}|{round(component.rotation, 1)}|"
                + ";".join(pin_parts)
            )
        lines.append(
            "This board map is authoritative for refdes, padNumber, net names and pin coordinates. "
            "Use it only for locating what is visibly touched by the probes. Do not invent components, "
            "pins, nets or coordinates; if the physical contact cannot be matched uniquely, return empty."
        )
        lines.append("</board_model>")
        return "\n".join(lines)


def _load_board_model() -> BoardModel:
    exports = _exports_dir()
    manifest_path = exports / "manifest.json"
    manifest = json.loads(_read_text(manifest_path))
    pcb = manifest["pcbs"][0]
    nets_path = exports / pcb["netsJson"]["name"]
    pnp_path = exports / (pcb.get("pnpCsv") or {}).get("name", "")
    bom_path = exports / (pcb.get("bomCsv") or {}).get("name", "")
    info_path = exports / (pcb.get("pcbInfo") or {}).get("name", "")
    nets = json.loads(_read_text(nets_path))

    pnp_rows = {
        str(row.get("Designator") or "").strip(): row
        for row in _read_csv_rows(pnp_path)
        if row.get("Designator")
    } if pnp_path.is_file() else {}
    bom_rows: dict[str, dict] = {}
    if bom_path.is_file():
        for row in _read_csv_rows(bom_path):
            for designator in str(row.get("Designator") or "").split(","):
                designator = designator.strip()
                if designator:
                    bom_rows[designator] = row

    components: dict[str, BoardComponent] = {}
    pins: dict[tuple[str, str], list[BoardPin]] = {}
    for raw in nets.get("components", []):
        ref = str(raw.get("designator") or "").strip()
        if not ref:
            continue
        pnp_row = pnp_rows.get(ref) or {}
        bom_row = bom_rows.get(ref) or {}
        value = (
            pnp_row.get("Value")
            or pnp_row.get("Comment")
            or bom_row.get("Value")
            or bom_row.get("Comment")
            or ""
        )
        footprint = pnp_row.get("Footprint") or bom_row.get("Footprint") or ""
        side = _side_of(raw, pnp_row)
        try:
            rotation = float(pnp_row.get("Rotation") or raw.get("rotation") or 0.0)
        except (TypeError, ValueError):
            rotation = 0.0
        component = BoardComponent(
            ref=ref,
            value=str(value).strip(),
            footprint=str(footprint).strip(),
            side=side,
            x=float(raw.get("x") or 0.0),
            y=float(raw.get("y") or 0.0),
            rotation=rotation,
        )
        for raw_pin in raw.get("pins", []):
            pad = str(raw_pin.get("padNumber") or "").strip()
            if not pad:
                continue
            try:
                layer = int(raw_pin.get("layer") or raw.get("layer") or 1)
            except (TypeError, ValueError):
                layer = 1
            pin = BoardPin(
                component=ref,
                pin=pad,
                net=str(raw_pin.get("net") or ""),
                x=float(raw_pin.get("x") or 0.0),
                y=float(raw_pin.get("y") or 0.0),
                layer=layer,
                z=_pin_z(layer, side, TOP_Z, BOTTOM_Z),
                side=side,
            )
            component.pins.append(pin)
            pins.setdefault((ref, pad), []).append(pin)
        components[ref] = component

    return BoardModel(
        name=str(pcb.get("name") or ""),
        project=str((manifest.get("project") or {}).get("name") or ""),
        exported_at=str(manifest.get("exportedAt") or ""),
        units=str(nets.get("units") or "mm"),
        z_top=TOP_Z,
        z_bottom=BOTTOM_Z,
        board_size_mm=_board_size_mm(info_path) if info_path.is_file() else None,
        components=components,
        pins=pins,
        source=str(exports),
    )


def _cache_key(exports: Path) -> tuple:
    try:
        manifest = json.loads(_read_text(exports / "manifest.json"))
        pcb = manifest["pcbs"][0]
        files = [exports / "manifest.json"]
        for key in ("netsJson", "pnpCsv", "bomCsv", "pcbInfo"):
            name = (pcb.get(key) or {}).get("name")
            if name:
                files.append(exports / name)
        return tuple((str(path), path.stat().st_mtime_ns) for path in files)
    except (OSError, ValueError, KeyError, IndexError):
        return ()


def get_board_model() -> BoardModel | None:
    exports = _exports_dir()
    try:
        key = _cache_key(exports)
    except OSError:
        return None
    if not key:
        return None
    with _CACHE_LOCK:
        if _CACHE["key"] == key and _CACHE["model"] is not None:
            return _CACHE["model"]
    try:
        model = _load_board_model()
    except (OSError, ValueError, KeyError, IndexError, TypeError):
        return None
    with _CACHE_LOCK:
        _CACHE["key"] = key
        _CACHE["model"] = model
    return model


def get_board_context_text() -> str:
    model = get_board_model()
    return model.context_text() if model is not None else ""


def hardware_is_measuring(hardware: dict | None) -> bool:
    """DM40A is actively measuring when connected and has a value/reading."""
    if not isinstance(hardware, dict):
        return False
    if hardware.get("connected") is not True:
        return False
    numeric = hardware.get("numericValue")
    if isinstance(numeric, (int, float)) and not isinstance(numeric, bool):
        return True
    value = hardware.get("value")
    return isinstance(value, (str, int, float)) and str(value).strip() != ""


def _first_text(item: dict, names: tuple[str, ...]) -> str:
    for name in names:
        value = item.get(name)
        if isinstance(value, (str, int, float)) and not isinstance(value, bool):
            text = str(value).strip()
            if text:
                return text
    return ""


def _normalize_color(value: Any) -> str:
    text = str(value or "").strip().lower()
    if text in ("red", "r", "红", "红色", "red probe", "红表笔"):
        return "red"
    if text in ("black", "b", "黑", "黑色", "black probe", "黑表笔"):
        return "black"
    return ""


def _confidence(value: Any) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    number = float(value)
    if number != number:
        return None
    return round(max(0.0, min(1.0, number)), 3)


def _model_position(item: dict) -> tuple[float, float, float] | None:
    """Read an optional model-supplied 3D coordinate for one probe."""
    candidate = item.get("position3d")
    if not isinstance(candidate, dict):
        candidate = item.get("position")
    if not isinstance(candidate, dict):
        return None
    try:
        x = float(candidate.get("x"))
        y = float(candidate.get("y"))
        z = float(candidate.get("z"))
    except (TypeError, ValueError):
        return None
    if not all(math.isfinite(value) for value in (x, y, z)):
        return None
    return x, y, z


def _same_position(pin: BoardPin, position: tuple[float, float, float]) -> bool:
    # The prompt shows coordinates rounded to 1-2 decimals; accept the small
    # copy/rounding error but not a guessed location.
    return (
        abs(pin.x - position[0]) <= 0.06
        and abs(pin.y - position[1]) <= 0.06
        and abs(pin.z - position[2]) <= 0.06
    )


def normalize_probe_contacts(
    raw: dict,
    hardware: dict | None,
    board: BoardModel | None = None,
) -> dict:
    """Validate the model's measuring/probes fields and enrich them with 3D data.

    The model is asked to name the component/pin and copy the exact
    ``net/position3d`` from the board map.  Model-supplied coordinates are
    checked against the board model; they are used (and can disambiguate
    duplicate pad numbers) only when they match a real board pin.  Otherwise
    the authoritative board values are used and the fallback is marked.  If
    the DM40A is not connected or has no reading, whatever the model said is
    cleared (the "not measuring -> empty" contract).
    """
    result: dict[str, Any] = {"measuring": False, "probes": [], "limitations": []}
    if not hardware_is_measuring(hardware):
        result["limitations"].append("DM40A 未连接或无有效读数，本次未判定表笔引脚。")
        return result
    board = board if board is not None else get_board_model()
    if board is None:
        result["limitations"].append("表笔引脚为空：当前没有可用的板卡 3D 结构数据。")
        return result
    if not isinstance(raw, dict):
        result["limitations"].append("表笔引脚为空：模型返回不是 JSON 对象。")
        return result
    measuring = raw.get("measuring")
    if not isinstance(measuring, bool):
        result["limitations"].append("表笔引脚为空：模型未给出 measuring 布尔字段。")
        return result
    if not measuring:
        return result
    raw_probes = raw.get("probes")
    if not isinstance(raw_probes, list) or len(raw_probes) != 2:
        result["limitations"].append("表笔引脚为空：测量中应返回恰好两个 probes 条目。")
        return result

    normalized: list[dict] = []
    for item in raw_probes:
        if not isinstance(item, dict):
            result["limitations"].append("表笔引脚为空：probes 条目不是对象。")
            return result
        component = _first_text(item, ("component", "ref", "designator"))
        pin = _first_text(item, ("pin", "pad", "padNumber"))
        candidates = board.lookup(component, pin)
        resolved_from = "pad"
        if not candidates:
            candidates = board.lookup_net(component, pin)
            resolved_from = "net"
        if not candidates:
            result["limitations"].append(
                f"表笔引脚为空：模型给出的 {component or '?'}:{pin or '?'} 不在板卡数据中。"
            )
            return result
        if resolved_from == "net":
            result["limitations"].append(
                f"模型用网络名 {component}:{pin} 表示引脚，已按网表唯一解析为 {candidates[0].component}.{candidates[0].pin}。"
            )
        model_position = _model_position(item)
        primary = candidates[0]
        position_source = "board"
        if model_position is not None:
            matched = [
                candidate
                for candidate in candidates
                if _same_position(candidate, model_position)
            ]
            if matched:
                # The model supplied the exact coordinate of one pad.  This is
                # especially useful when one designator/pin maps to multiple
                # physical pads (e.g. U2.41): use the model's own localization
                # to disambiguate after checking it is a real board position.
                candidates = matched
                primary = matched[0]
                position_source = "model"
            else:
                result["limitations"].append(
                    f"模型给出的 3D 坐标与 {primary.component}.{primary.pin} 的板卡数据不一致，已以板卡数据为准。"
                )
        positions = [
            {
                "layer": candidate.layer,
                "side": candidate.side,
                "throughHole": candidate.layer == 12,
                "position3d": {
                    "x": round(candidate.x, 3),
                    "y": round(candidate.y, 3),
                    "z": round(candidate.z, 3),
                },
            }
            for candidate in candidates
        ]
        ambiguous = len(candidates) > 1
        component = board.components.get(primary.component)
        normalized.append(
            {
                "color": _normalize_color(item.get("color")),
                "component": primary.component,
                "pin": primary.pin,
                "net": primary.net or None,
                "resolvedFrom": resolved_from,
                "componentSide": component.side if component else primary.side,
                "side": primary.side,
                "ambiguous": ambiguous,
                "positionSource": position_source,
                "modelPosition3d": (
                    {
                        "x": round(model_position[0], 3),
                        "y": round(model_position[1], 3),
                        "z": round(model_position[2], 3),
                    }
                    if model_position is not None
                    else None
                ),
                "position3d": positions[0]["position3d"] if not ambiguous else None,
                "positions3d": positions,
                "confidence": _confidence(item.get("confidence")),
                "evidence": _first_text(item, ("evidence", "reason", "detail"))[:300],
            }
        )
    keys = {(item["component"], item["pin"]) for item in normalized}
    if len(keys) != 2:
        result["limitations"].append("表笔引脚为空：两只表笔指向了同一个引脚。")
        return result
    result["measuring"] = True
    result["probes"] = normalized
    return result
