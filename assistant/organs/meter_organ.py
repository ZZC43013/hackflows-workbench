"""
DM40A 蓝牙数字万用表测试器官 (meter_organ)

提供给桌面调试助手后端与 AI Agent 使用的统一接口：
1. 异步/同步 Python API (DM40Meter)
2. AI Function-Calling / MCP 标准工具定义 (AI_TOOLS_SCHEMA) 与统一调度器 (call_tool)
3. 命令行 JSON 输出入口 (python -m assistant.organs.meter_organ)
"""

from __future__ import annotations

import argparse
import asyncio
import json
import sys
import time
from pathlib import Path
from typing import Any, Dict, List, Optional

from bleak import BleakScanner

# 复用工作区 dm40ble 驱动
_DM40BLE_DIR = Path(__file__).resolve().parents[2] / "dm40a_refs" / "dm40ble"
if str(_DM40BLE_DIR) not in sys.path:
    sys.path.insert(0, str(_DM40BLE_DIR))

from dm40ble import Com_DM40A  # noqa: E402

DEFAULT_DM40_ADDRESS = "18:1B:B8:A2:2E:6E"

MODE_METHODS = {
    "dc_voltage": "set_dc_voltage_mode",
    "ac_voltage": "set_ac_voltage_mode",
    "dc_current": "set_dc_current_mode",
    "ac_current": "set_ac_current_mode",
    "resistance": "set_resistance_mode",
    "capacitance": "set_capacitance_mode",
    "frequency": "set_frequency_mode",
    "temperature": "set_temperature_mode",
    "diode": "set_diode_mode",
    "continuity": "set_continuity_mode",
}

# 基于 opendm40 bt-protocol.md (V2.6 固件逆向) 与实测 mode_byte 对齐
MODE_BYTES = {
    "dc_voltage": 0x30,
    "ac_voltage": 0x70,
    "dc_current": 0x39,
    "ac_current": 0x79,
    "resistance": 0x32,
    "continuity": 0x44,
    "diode": 0x04,
    "capacitance": 0x03,
    "frequency": 0x05,
    "temperature": 0x45,
}


def build_dm40_frame(cmd: int, data: bytes = b"") -> bytes:
    """构造 DM40 协议请求帧：AF 05 03 [CMD] [LEN] [DATA...] [CRC]。"""
    body = bytes([0xAF, 0x05, 0x03, cmd & 0xFF, len(data) & 0xFF]) + bytes(data)
    crc = (256 - (sum(body) % 256)) & 0xFF
    return body + bytes([crc])

# 单位换算为基准单位 (V, A, Ω, F, Hz, °C) 便于 AI 做范围比较
_UNIT_SCALE = {
    "uv": 1e-6,
    "mv": 1e-3,
    "v": 1.0,
    "ua": 1e-6,
    "ma": 1e-3,
    "a": 1.0,
    "ω": 1.0,
    "ohm": 1.0,
    "kω": 1e3,
    "kohm": 1e3,
    "mω": 1e6,
    "mohm": 1e6,
    "pf": 1e-12,
    "nf": 1e-9,
    "uf": 1e-6,
    "mf": 1e-3,
    "f": 1.0,
    "hz": 1.0,
    "khz": 1e3,
    "mhz": 1e6,
    "°c": 1.0,
    "c": 1.0,
}


def normalize_unit_value(value: float, unit: str) -> Optional[float]:
    """将读数换算为标准 SI 单位数值（V/A/Ω/F/Hz/°C），无法识别时返回 None。"""
    if value is None or not unit:
        return None
    scale = _UNIT_SCALE.get(unit.strip().lower())
    return round(value * scale, 9) if scale is not None else None


async def discover_dm40(timeout: float = 5.0) -> List[Dict[str, Any]]:
    """扫描附近的 DM40 系列 BLE 设备，按信号强度降序返回。"""
    devices = await BleakScanner.discover(timeout=timeout, return_adv=True)
    found: List[Dict[str, Any]] = []
    for dev, adv in devices.values():
        name = (dev.name or adv.local_name or "").strip()
        uuids = [u.lower() for u in (adv.service_uuids or [])]
        if (
            "DM40" in name.upper()
            or "C-1-ATK" in name.upper()
            or any("fff0" in u for u in uuids)
        ):
            # 过滤非万用表的大疆等 fff0 设备
            if name and not ("DM40" in name.upper() or "ATK" in name.upper()):
                continue
            found.append(
                {
                    "name": name or "DM40",
                    "address": dev.address,
                    "rssi": adv.rssi,
                }
            )
    found.sort(key=lambda x: x["rssi"], reverse=True)
    return found


class DM40Meter:
    """面向 AI 与上层服务的 DM40A 万用表封装。"""

    def __init__(self, address: Optional[str] = DEFAULT_DM40_ADDRESS, max_retry: int = 2):
        self.address = address
        self.max_retry = max_retry
        self._dev: Optional[Com_DM40A] = None

    async def __aenter__(self) -> "DM40Meter":
        await self.connect()
        return self

    async def __aexit__(self, exc_type, exc_val, exc_tb) -> None:
        await self.disconnect()

    async def connect(self) -> str:
        """连接 DM40A；若未指定地址则自动扫描。"""
        if self._dev and self._dev._client and self._dev._client.is_connected:
            return self.address or ""

        target_addr = self.address
        if not target_addr:
            candidates = await discover_dm40(timeout=5.0)
            if not candidates:
                raise RuntimeError("未扫描到 DM40 BLE 设备，请确认蓝牙已开启且未被占用")
            target_addr = candidates[0]["address"]
            self.address = target_addr

        dev = Com_DM40A(device_addr=target_addr, max_retry=self.max_retry)
        await dev.connect()
        self._dev = dev
        return target_addr

    async def disconnect(self) -> None:
        """断开 BLE 连接。"""
        if self._dev:
            try:
                await self._dev.disconnect()
            finally:
                self._dev = None

    async def read_once(self) -> Dict[str, Any]:
        """读取单次测量结果，返回适合 AI 消费的结构化字典。"""
        addr = await self.connect()
        assert self._dev is not None
        value, unit, mode = await self._dev.get_data()
        ts = time.time()
        if value is None:
            return {
                "ok": False,
                "device": "DM40A",
                "address": addr,
                "error": "未收到有效测量数据（请检查万用表是否处于测量界面）",
                "timestamp": ts,
            }
        return {
            "ok": True,
            "device": "DM40A",
            "address": addr,
            "mode": mode,
            "value": value,
            "unit": unit,
            "si_value": normalize_unit_value(value, unit),
            "timestamp": ts,
            "summary": f"{value} {unit} ({mode})",
        }

    async def sample_stats(self, count: int = 5, interval_s: float = 0.3) -> Dict[str, Any]:
        """连续采样多次并计算均值/极值，帮助 AI 判断信号稳定性。"""
        count = max(1, min(int(count), 50))
        addr = await self.connect()
        samples: List[Dict[str, Any]] = []
        for i in range(count):
            res = await self.read_once()
            if res.get("ok"):
                samples.append(res)
            if i < count - 1:
                await asyncio.sleep(interval_s)

        if not samples:
            return {
                "ok": False,
                "device": "DM40A",
                "address": addr,
                "error": "连续采样均未收到有效数据",
            }

        vals = [s["value"] for s in samples]
        si_vals = [s["si_value"] for s in samples if s.get("si_value") is not None]
        unit = samples[-1]["unit"]
        mode = samples[-1]["mode"]
        mean_val = round(sum(vals) / len(vals), 4)
        return {
            "ok": True,
            "device": "DM40A",
            "address": addr,
            "mode": mode,
            "unit": unit,
            "count": len(samples),
            "mean": mean_val,
            "min": min(vals),
            "max": max(vals),
            "si_mean": round(sum(si_vals) / len(si_vals), 9) if si_vals else None,
            "samples": vals,
            "summary": f"{mode}: mean={mean_val} {unit}, min={min(vals)}, max={max(vals)} (n={len(samples)})",
        }

    async def _send_frame(self, cmd: int, data: bytes = b"", timeout: float = 1.5) -> Dict[str, Any]:
        """发送 DM40 控制帧并解析应答状态（0=OK）。"""
        addr = await self.connect()
        assert self._dev is not None
        frame = build_dm40_frame(cmd, data)
        resp = await self._dev.send_command(frame, timeout=timeout)
        if resp is None or len(resp) < 6:
            return {
                "ok": False,
                "device": "DM40A",
                "address": addr,
                "cmd": f"0x{cmd:02x}",
                "request_hex": frame.hex(" "),
                "response_hex": resp.hex(" ") if resp else "",
                "error": "控制指令无应答（请确认万用表处于测量界面）",
            }
        header_ok = len(resp) >= 6 and resp[0] == 0xDF and resp[3] == (cmd & 0xFF)
        status = int(resp[5]) if header_ok and resp[4] >= 1 else None
        ok = header_ok and status == 0
        result: Dict[str, Any] = {
            "ok": ok,
            "device": "DM40A",
            "address": addr,
            "cmd": f"0x{cmd:02x}",
            "status": status,
            "request_hex": frame.hex(" "),
            "response_hex": resp.hex(" "),
        }
        if not ok:
            result["error"] = f"设备返回异常状态: status={status}, resp={resp.hex(' ')}"
        return result

    async def set_mode(self, mode: str) -> Dict[str, Any]:
        """切换万用表测量模式（CMD 0x06 + 协议校验和）。"""
        key = mode.strip().lower()
        mode_byte = MODE_BYTES.get(key)
        if mode_byte is None:
            return {
                "ok": False,
                "error": f"不支持的模式 '{mode}'，可选: {list(MODE_BYTES.keys())}",
            }
        res = await self._send_frame(0x06, bytes([mode_byte]))
        res["action"] = "set_mode"
        res["requested_mode"] = key
        res["mode_byte"] = f"0x{mode_byte:02x}"
        res["summary"] = f"切换模式 {key} (0x{mode_byte:02x}): {'成功' if res['ok'] else '失败'}"
        return res

    async def set_hold(self, enabled: bool) -> Dict[str, Any]:
        """开启/关闭 HOLD 读数保持（CMD 0x04）。"""
        flag = 1 if enabled else 0
        res = await self._send_frame(0x04, bytes([flag]))
        res["action"] = "hold"
        res["enabled"] = bool(flag)
        res["summary"] = f"HOLD {'开启' if flag else '关闭'}: {'成功' if res['ok'] else '失败'}"
        return res

    async def set_rel(self, enabled: bool) -> Dict[str, Any]:
        """开启/关闭 REL 相对测量（CMD 0x05；HOLD 激活时会被仪表忽略）。"""
        flag = 1 if enabled else 0
        res = await self._send_frame(0x05, bytes([flag]))
        res["action"] = "rel"
        res["enabled"] = bool(flag)
        res["summary"] = f"REL {'开启' if flag else '关闭'}: {'成功' if res['ok'] else '失败'}"
        return res

    async def reset_state(self) -> Dict[str, Any]:
        """复位 REL 与 HOLD 状态（CMD 0x03）。"""
        res = await self._send_frame(0x03, bytes([0x00]))
        res["action"] = "reset"
        res["summary"] = f"复位 REL/HOLD: {'成功' if res['ok'] else '失败'}"
        return res

    async def verify_range(
        self,
        expected_min: float,
        expected_max: float,
        expected_unit: str = "V",
        count: int = 3,
    ) -> Dict[str, Any]:
        """采样并与预期范围比对（使用 SI 基准单位自动换算，如 mV 与 V 自动对齐）。"""
        stats = await self.sample_stats(count=count, interval_s=0.3)
        if not stats.get("ok"):
            return stats

        min_si = normalize_unit_value(expected_min, expected_unit)
        max_si = normalize_unit_value(expected_max, expected_unit)
        measured_si = stats.get("si_mean")
        if min_si is None or max_si is None or measured_si is None:
            return {
                **stats,
                "passed": False,
                "error": f"单位无法自动换算比对: measured={stats.get('unit')}, expected={expected_unit}",
            }

        passed = min_si <= measured_si <= max_si
        return {
            **stats,
            "passed": passed,
            "expected": {"min": expected_min, "max": expected_max, "unit": expected_unit},
            "summary": (
                f"{'PASS' if passed else 'FAIL'}: 实测均值 {stats['mean']} {stats['unit']} "
                f"(预期 {expected_min}~{expected_max} {expected_unit})"
            ),
        }


# ==================== AI Tool / Function Calling 规范 ====================

AI_TOOLS_SCHEMA: List[Dict[str, Any]] = [
    {
        "type": "function",
        "function": {
            "name": "dm40_read_measurement",
            "description": "读取正点原子 DM40A 蓝牙万用表当前的单次实时测量值、单位和模式。",
            "parameters": {
                "type": "object",
                "properties": {
                    "address": {
                        "type": "string",
                        "description": "可选，DM40A 的蓝牙 MAC 地址；留空则使用默认地址或自动扫描。",
                    }
                },
                "required": [],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "dm40_sample_stats",
            "description": "连续采样 DM40A 多次并返回均值、最小值、最大值及采样序列，用于判断电压/电流等测点是否稳定。",
            "parameters": {
                "type": "object",
                "properties": {
                    "count": {"type": "integer", "description": "采样次数 (1-50)，默认 5", "default": 5},
                    "interval_s": {"type": "number", "description": "采样间隔（秒），默认 0.3", "default": 0.3},
                    "address": {"type": "string", "description": "可选，DM40A 的蓝牙 MAC 地址"},
                },
                "required": [],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "dm40_set_mode",
            "description": "切换 DM40A 万用表的测量模式。",
            "parameters": {
                "type": "object",
                "properties": {
                    "mode": {
                        "type": "string",
                        "enum": list(MODE_METHODS.keys()),
                        "description": "目标测量模式",
                    },
                    "address": {"type": "string", "description": "可选，DM40A 的蓝牙 MAC 地址"},
                },
                "required": ["mode"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "dm40_verify_range",
            "description": "采集 DM40A 读数并判断是否落在预期范围内（自动处理 mV/V、mA/A 等单位换算），用于硬件测点自动验收。",
            "parameters": {
                "type": "object",
                "properties": {
                    "expected_min": {"type": "number", "description": "预期下限"},
                    "expected_max": {"type": "number", "description": "预期上限"},
                    "expected_unit": {"type": "string", "description": "预期单位，如 V、mV、A、mA、ohm", "default": "V"},
                    "count": {"type": "integer", "description": "采样次数，默认 3", "default": 3},
                    "address": {"type": "string", "description": "可选，DM40A 的蓝牙 MAC 地址"},
                },
                "required": ["expected_min", "expected_max"],
            },
        },
    },
]


async def call_tool_async(name: str, arguments: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """异步执行 AI 工具调用并返回 JSON 可序列化的结果字典。"""
    args = arguments or {}
    address = args.get("address", DEFAULT_DM40_ADDRESS)
    async with DM40Meter(address=address) as meter:
        if name == "dm40_read_measurement":
            return await meter.read_once()
        if name == "dm40_sample_stats":
            return await meter.sample_stats(
                count=args.get("count", 5),
                interval_s=args.get("interval_s", 0.3),
            )
        if name == "dm40_set_mode":
            return await meter.set_mode(mode=args["mode"])
        if name == "dm40_verify_range":
            return await meter.verify_range(
                expected_min=args["expected_min"],
                expected_max=args["expected_max"],
                expected_unit=args.get("expected_unit", "V"),
                count=args.get("count", 3),
            )
    return {"ok": False, "error": f"未知工具: {name}"}


def call_tool(name: str, arguments: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """同步封装，便于非 async 代码或传统后端路由直接调用。"""
    return asyncio.run(call_tool_async(name, arguments))


def _cli_main() -> None:
    parser = argparse.ArgumentParser(description="DM40A AI 工具命令行入口")
    parser.add_argument("--action", choices=["scan", "read", "stats", "mode", "verify"], default="read")
    parser.add_argument("--address", default=DEFAULT_DM40_ADDRESS)
    parser.add_argument("--count", type=int, default=3)
    parser.add_argument("--mode", default="dc_voltage")
    parser.add_argument("--min", dest="expected_min", type=float, default=0.0)
    parser.add_argument("--max", dest="expected_max", type=float, default=5.0)
    parser.add_argument("--unit", default="V")
    args = parser.parse_args()

    if args.action == "scan":
        result = {"ok": True, "devices": asyncio.run(discover_dm40())}
    elif args.action == "read":
        result = call_tool("dm40_read_measurement", {"address": args.address})
    elif args.action == "stats":
        result = call_tool("dm40_sample_stats", {"address": args.address, "count": args.count})
    elif args.action == "mode":
        result = call_tool("dm40_set_mode", {"address": args.address, "mode": args.mode})
    else:
        result = call_tool(
            "dm40_verify_range",
            {
                "address": args.address,
                "expected_min": args.expected_min,
                "expected_max": args.expected_max,
                "expected_unit": args.unit,
                "count": args.count,
            },
        )
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    _cli_main()
