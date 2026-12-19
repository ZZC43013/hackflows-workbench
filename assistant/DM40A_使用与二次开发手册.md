# 正点原子 DM40A 蓝牙万用表 · 资料汇总与二次开发手册

> 本文档整理了 **ALIENTEK DM40A** 的官方资料索引、实测 BLE 协议参数、Web 上位机用法，以及面向 AI Agent / Python 后端的封装接口（`assistant/organs/meter_organ.py`）。

---

## 1. 实测硬件与 BLE 通信参数

在当前 Windows 环境下已对真机完成连接与数据读取验证：

* **设备名称**：`DM40A`
* **实测 MAC 地址**：`18:1B:B8:A2:2E:6E`
* **实测 GATT 服务与特征值**（注意：实际固件使用 `fff0` 系列，而非网传的 `ffff`/`ff01`）：
  * **Service UUID**：`0000fff0-0000-1000-8000-00805f9b34fb`
  * **Write 特征值**：`0000fff1-0000-1000-8000-00805f9b34fb`
  * **Notify 特征值**：`0000fff2-0000-1000-8000-00805f9b34fb`
  * **其他特征值**：`0000fff3-0000-1000-8000-00805f9b34fb`
* **帧结构与常用 HEX 指令**：
  * 获取当前测量读数：`AF 05 03 09 00 40`
  * 切换直流电压（DCV）：`AF 05 03 06 01 30 12`
  * 切换交流电压（ACV）：`AF 05 03 06 01 31 13`
  * 切换直流电流（DCA）：`AF 05 03 06 01 39 09`
  * 切换交流电流（ACA）：`AF 05 03 06 01 3A 08`

---

## 2. 官方资料与固件索引

本地官方资料目录：`G:\BaiduNetdiskDownload\13、【正点原子】DM40数字万用表`

* **用户手册**：
  * `DM40数字万用表用户手册 V1.9.pdf`
  * `DM40示波器&信号发生器手册 V1.5.pdf`
* **固件说明**（`DM40万用表固件\`）：
  * 最新固件包：`dm40_v_2_6.bin`
  * 蓝牙功能要求：**V2.1（2025-03-24）及以上固件** 才支持 BLE 蓝牙。
* **官方手机 App**（`蓝牙APP\1.82\`）：
  * `ATK-XTOOL.apk`（安卓端）

### 蓝牙开启步骤（真机操作）
1. 开机后进入 **设置 → 其他设置**，打开 **蓝牙开关**。
2. **退回万用表测量主界面**（确认未在后台被手机 App 占用连接）。

---

## 3. 环境安装

本开发包已在 `Python 3.12` + `Windows` 验证通过，依赖位于 `assistant/requirements.txt`：

```bash
pip install -r assistant/requirements.txt
```

---

## 4. 使用方式一：AI 工具接口 / Python 二次开发（推荐）

封装模块位于 `assistant/organs/meter_organ.py`，已适配大模型 Function Calling / MCP 规范与自动化测试脚本。

### 4.1 给 AI 模型调用（Function Calling / MCP）

```python
import json
from assistant.organs.meter_organ import AI_TOOLS_SCHEMA, call_tool

# 1. 将 AI_TOOLS_SCHEMA 传入大模型的 tools 参数
# 2. 当模型触发工具调用时，直接通过 call_tool 分发：
res = call_tool("dm40_verify_range", {
    "expected_min": 3.2,
    "expected_max": 3.4,
    "expected_unit": "V",
    "count": 3,
})
print(json.dumps(res, ensure_ascii=False, indent=2))
```

### 4.2 内置的 4 个 AI 工具说明

| 工具名称 | 功能说明 | 关键参数 |
| :--- | :--- | :--- |
| `dm40_read_measurement` | 读取单次测量值、单位、模式与 SI 换算值 | `address`（可选） |
| `dm40_sample_stats` | 连续采样多次，返回均值、最小值、最大值与采样数组 | `count`（默认 5）、`interval_s`（默认 0.3） |
| `dm40_set_mode` | 远程切换万用表测量模式 | `mode`（如 `dc_voltage`、`resistance`、`continuity` 等 10 种） |
| `dm40_verify_range` | 采样并与预期范围比对（自动换算 `mV`/`V` 等），返回 `passed` | `expected_min`、`expected_max`、`expected_unit`、`count` |

### 4.3 异步 Python API 用法

```python
import asyncio
from assistant.organs.meter_organ import DM40Meter

async def demo():
    # 不传 address 时会自动扫描附近的 DM40 设备
    async with DM40Meter(address="18:1B:B8:A2:2E:6E") as meter:
        print(await meter.read_once())
        print(await meter.sample_stats(count=5))
        print(await meter.verify_range(0.0, 5.0, "V"))

asyncio.run(demo())
```

### 4.4 命令行调试入口（CLI）

```bash
# 扫描附近 DM40 设备
python -m assistant.organs.meter_organ --action scan

# 单次读取当前数据
python -m assistant.organs.meter_organ --action read

# 连续采样 5 次统计
python -m assistant.organs.meter_organ --action stats --count 5

# 切换模式（如直流电压）
python -m assistant.organs.meter_organ --action mode --mode dc_voltage

# 测点范围自动验收
python -m assistant.organs.meter_organ --action verify --min 3.2 --max 3.4 --unit V --count 3
```

---

## 5. 使用方式二：Web 实时上位机

开源 Web 上位机位于 `dm40a_refs/dm40ble/web_server.py`（已绑定地址 `18:1B:B8:A2:2E:6E`）。

```bash
cd dm40a_refs/dm40ble
python web_server.py
```

启动后浏览器访问：`http://localhost:5001`，点击 **连接设备** 即可通过 WebSocket 实时查看读数并切换档位。

> **注意**：`web_server.py` 连接万用表期间会独占 BLE 通道；若要改用 `meter_organ.py` 或其他脚本连接，请先在网页点击断开（或调用 `POST http://localhost:5001/api/disconnect`）。

---

## 6. 开源参考与进阶路线

* **BLE Python 驱动与 Web 上位机**：`dm40a_refs/dm40ble/`
* **开源固件（USB SCPI 程控路线）**：`dm40a_refs/opendm40/`（本打包压缩包未包含约 50MB 的固件源码仓库，如需刷写开源固件可直接在工作区 `dm40a_refs/opendm40` 查看）。

---

## 7. 常见避坑排查

1. **扫不到设备**：
   * 确认 DM40A 处于**测量主界面**且蓝牙图标已开启。
   * 确认未被手机 `ATK-XTOOL` 或电脑后台其他脚本（如 `web_server.py`）占用连接。
2. **旧版 `find_dm40.py` 扫描全显示“未知”**：
   * 新版 `bleak`（如 `3.1.0`）中 `BleakScanner.discover(return_adv=True)` 返回 `{addr: (BLEDevice, AdvertisementData)}`，遍历时需用 `.values()` 而非 `.items()`。`meter_organ.py` 中的 `discover_dm40()` 已修复此问题。
