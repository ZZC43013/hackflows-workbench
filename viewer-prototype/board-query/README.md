# A2 离线工程查询与一致性核验模块 (`viewer-prototype/board-query`)

本目录实现 `team-kit/TASKS.md` 与 `team-kit/ANTIGRAVITY.md` 中 **A2（离线工程查询与一致性核验）** 的独立只读模块，供控制台 D3/D4 只读接入，仅使用 Node.js 内置模块，零第三方依赖。

## 文件清单

- `index.js`：可导入的只读 JS 模块（`createBoardQuery` / `loadBoardQuery`、`BoardQueryError`、`ERROR_CODES`）
- `parsers.js`：相对路径定位、`manifest.json` / `*_nets.json` / `项目资料/调试验收/测点.csv` / `board.json` 及可选 PnP/BOM 解析器
- `errors.js`：结构化错误类型与错误码定义（未知项、缺文件、重复位号明确报错，不猜值）
- `cli.js`：命令行入口（支持 `designator`、`pad`、`net`、`verify`、`summary`）
- `board-query.test.js`：基于 `node --test` 的自动化单元测试
- `README.md`：本说明文档

## 输入与路径定位规则

- 默认从仓库根目录按相对路径读取：
  - `viewer-prototype/exports/hackflows/manifest.json`
  - 同目录 `pcb_1_PCB1_nets.json`（优先读取 `manifest` 声明的相对文件名，否则按同目录 `pcb_<index+1>_<pcbName>_nets.json` 或唯一 `*_nets.json` 定位；忽略 `manifest.json` 中记录的宿主机绝对路径）
  - 交叉核对参考文件（仅默认样本或显式指定时加载）：`项目资料/调试验收/测点.csv`、`team-kit/board.json`
- **多工程安全边界**：
  - 不硬编码 `69` 器件或 `15` 测点数量，所有数量从实际导出文件动态计算。
  - 若加载其他工程（自定义 `--manifest` / `manifestPath`），默认不附带旧板参考文件；即使显式传入旧板 `项目资料/调试验收/测点.csv` 或 `team-kit/board.json`，若参考归属工程与 `manifest.project.name` 不匹配，或测点实际网络与参考网络不一致，模块会明确拒绝套用旧板设计预期。
- **设计预期与实测边界**：
  - 测点条件与预期值（如 TP4 在正常档、USB 供电、相对 GND 约 `3.3V`）均标注 `valueKind: "design_expectation"`、`isMeasured: false`、`canConcludeFault: false`，仅作静态设计参考，不能标为实测值，也不能单独用于判定 F2 等硬件故障。

## 调用命令

在仓库根目录执行：

```bash
# 1. 按位号查询（含器件中心、全部焊盘中心、网络与适用设计预期）
node viewer-prototype/board-query/cli.js designator TP4

# 2. 按位号 + 焊盘号查询（也支持 TP4.1 或 TP4:1）
node viewer-prototype/board-query/cli.js pad TP4 1

# 3. 按网络名反查（列出所有相关器件、焊盘与测点）
node viewer-prototype/board-query/cli.js net RST

# 4. 运行一致性核验（通过返回退出码 0，存在错误返回退出码 1）
node viewer-prototype/board-query/cli.js verify

# 5. 查看快照元信息与统计摘要
node viewer-prototype/board-query/cli.js summary

# 6. 查询其他导出工程（不套用 hackflows 旧板预期）
node viewer-prototype/board-query/cli.js verify --manifest path/to/other/manifest.json --no-ref

# 7. 运行全部单元测试
node --test viewer-prototype/board-query/board-query.test.js
```

### JS 模块导入示例（供 D3/D4 只读接入）

```js
const { createBoardQuery } = require('./viewer-prototype/board-query');

const board = createBoardQuery();
const tp4Pin1 = board.queryPad('TP4', '1');
const rstNet = board.queryNet('RST');
const report = board.verify();
```

ESM 同样支持具名导入：

```js
import { createBoardQuery } from './viewer-prototype/board-query/index.js';
```

## 示例 JSON

### 1. 查询 `TP4` 的 `1` 脚（`cli.js pad TP4 1` 实测输出）

```json
{
  "queryType": "pad",
  "query": {
    "designator": "TP4",
    "padNumber": "1"
  },
  "source": {
    "projectName": "hackflows",
    "projectUuid": "b9a1af2a3fae169c80cb61655ef3523c595e65d0fc8b804d74f23f79552f62ea",
    "pcbName": "PCB1",
    "exportedAt": "2026-12-18T04:23:03.510Z",
    "manifestFile": "viewer-prototype/exports/hackflows/manifest.json",
    "netsFile": "viewer-prototype/exports/hackflows/pcb_1_PCB1_nets.json",
    "units": "mm"
  },
  "designator": "TP4",
  "padNumber": "1",
  "net": "RST",
  "connected": true,
  "model": "TP-黄色测试点",
  "footprint": "TESTPOINT-TH_BD3.2",
  "isTestPoint": true,
  "units": "mm",
  "componentCenter": {
    "x": 45,
    "y": 64,
    "units": "mm",
    "layer": 1,
    "side": "Top",
    "rotationDeg": 0,
    "coordinateKind": "component_center",
    "source": "viewer-prototype/exports/hackflows/pcb_1_PCB1_nets.json"
  },
  "padCenter": {
    "x": 45.001,
    "y": 64,
    "units": "mm",
    "layer": 12,
    "layerName": "Multi-Layer",
    "coordinateKind": "pad_center",
    "source": "viewer-prototype/exports/hackflows/pcb_1_PCB1_nets.json"
  },
  "offsetFromComponentCenter": {
    "dx": 0.001,
    "dy": 0,
    "distanceMm": 0.001,
    "units": "mm"
  },
  "componentNets": [
    "RST"
  ],
  "testPointSpec": {
    "applicable": true,
    "reason": "matched",
    "valueKind": "design_expectation",
    "isMeasured": false,
    "canConcludeFault": false,
    "boardVersion": "0.6",
    "boardId": "hackflows-v0.6",
    "expectedNet": "RST",
    "condition": "正常档，USB供电，相对GND",
    "expected": "约3.3V",
    "disclaimer": "仅设计预期（静态工程参考值），非实测值，不可据此标为实测或单独判定 F2 等硬件故障。",
    "sources": [
      "项目资料/调试验收/测点.csv",
      "team-kit/board.json"
    ]
  }
}
```

### 2. 网络反查 `RST`（`cli.js net RST` 关键结构摘录）

`RST` 共关联 **6 个器件、6 个焊盘**（`U1:7`、`J2:4`、`F2:1`、`R4:2`、`C7:1`、`TP4:1`）及 1 个测点 `TP4`：

```json
{
  "queryType": "net",
  "query": { "net": "RST" },
  "source": {
    "projectName": "hackflows",
    "pcbName": "PCB1",
    "exportedAt": "2026-12-18T04:23:03.510Z",
    "manifestFile": "viewer-prototype/exports/hackflows/manifest.json",
    "netsFile": "viewer-prototype/exports/hackflows/pcb_1_PCB1_nets.json",
    "units": "mm"
  },
  "net": "RST",
  "units": "mm",
  "componentCount": 6,
  "padCount": 6,
  "pads": [
    { "designator": "U1", "padNumber": "7", "net": "RST", "isTestPoint": false, "padCenter": { "x": 50.249, "y": 35.75, "units": "mm", "layer": 1, "layerName": "Top" } },
    { "designator": "J2", "padNumber": "4", "net": "RST", "isTestPoint": false, "padCenter": { "x": 90.541, "y": 55.001, "units": "mm", "layer": 12, "layerName": "Multi-Layer" } },
    { "designator": "F2", "padNumber": "1", "net": "RST", "isTestPoint": false, "padCenter": { "x": 23.731, "y": 75.001, "units": "mm", "layer": 12, "layerName": "Multi-Layer" } },
    { "designator": "R4", "padNumber": "2", "net": "RST", "isTestPoint": false, "padCenter": { "x": 61.999, "y": 30, "units": "mm", "layer": 1, "layerName": "Top" } },
    { "designator": "C7", "padNumber": "1", "net": "RST", "isTestPoint": false, "padCenter": { "x": 55.001, "y": 30, "units": "mm", "layer": 1, "layerName": "Top" } },
    { "designator": "TP4", "padNumber": "1", "net": "RST", "isTestPoint": true, "padCenter": { "x": 45.001, "y": 64, "units": "mm", "layer": 12, "layerName": "Multi-Layer" } }
  ]
}
```

### 3. 一致性核验摘要（`cli.js verify` 实测输出摘要）

```json
{
  "ok": true,
  "source": {
    "projectName": "hackflows",
    "pcbName": "PCB1",
    "exportedAt": "2026-12-18T04:23:03.510Z",
    "manifestFile": "viewer-prototype/exports/hackflows/manifest.json",
    "netsFile": "viewer-prototype/exports/hackflows/pcb_1_PCB1_nets.json",
    "units": "mm"
  },
  "references": {
    "applicable": true,
    "reason": "matched",
    "testPointsCsv": "项目资料/调试验收/测点.csv",
    "boardJson": "team-kit/board.json",
    "boardId": "hackflows-v0.6",
    "csvVersions": ["0.6"]
  },
  "counts": {
    "declaredComponentCount": 69,
    "actualComponentEntries": 69,
    "uniqueDesignatorCount": 69,
    "duplicateDesignatorCount": 0,
    "testPointCount": 15,
    "csvTestPointCount": 15,
    "boardJsonPartCount": 69,
    "boardJsonTestPointCount": 15,
    "netCount": 37
  },
  "errorCount": 0,
  "noticeCount": 18
}
```

### 4. 未知位号报错示例（退出码 `1`，stderr）

```json
{
  "error": {
    "name": "BoardQueryError",
    "code": "UNKNOWN_DESIGNATOR",
    "message": "未知位号: NO_SUCH_PART (工程 hackflows)",
    "details": {
      "designator": "NO_SUCH_PART",
      "projectName": "hackflows"
    }
  }
}
```

## 测试结果

执行命令：`node --test viewer-prototype/board-query/board-query.test.js`

- 总计：**10 项测试，10 通过，0 失败**（耗时约 270 ms）
- 覆盖场景：
  1. `hackflows` 样本 `TP4` 及 `TP4` 1 脚查询（器件中心 `(45, 64)` mm、焊盘中心 `(45.001, 64)` mm、设计预期非实测且不可判定 F2）
  2. `RST` 网络反查（全部 6 个器件/焊盘及 `TP4` 测点）
  3. `hackflows` 样本一致性核验（69 唯一器件、15 测点、37 网络、0 错误、18 条差异提示）
  4. 未知位号、未知焊盘、未知网络明确报错（`UNKNOWN_DESIGNATOR` / `UNKNOWN_PAD` / `UNKNOWN_NET`）
  5. 缺文件报错（缺失 `manifest.json`、缺失同目录 `*_nets.json`、缺失显式参考文件，返回 `MISSING_FILE`）
  6. 重复位号检测（`verify` 报 `duplicate_designator` 且 `ok: false`，按位号/焊盘/网络查询返回 `DUPLICATE_DESIGNATOR` 拒绝猜值）
  7. 网络不一致检测（`verify` 报 `test_point_net_mismatch`，查询结果自动禁用旧设计预期）
  8. 新工程非硬编码验证与旧板预期隔离（2 器件 1 测点新工程可独立通过；显式传入旧板参考文件时因 `reference_project_mismatch` 拒绝套用旧板预期）
  9. 器件中心坐标不一致检测（`component_center_mismatch`）
  10. CLI 入口全流程测试（`pad TP4 1`、`pad TP4.1 --compact`、`net RST`、`verify` 及未知位号非零退出码）

## 本次样本数据差异与来源说明

本次核对对象：`viewer-prototype/exports/hackflows/manifest.json` + `pcb_1_PCB1_nets.json` vs `项目资料/调试验收/测点.csv` vs `team-kit/board.json`（参考 `项目资料/项目说明/评审说明.md`）。

- **一致性通过项**：
  - 唯一位号数：`pcb_1_PCB1_nets.json` 实际 69 个唯一位号（无重复），与 `componentCount=69`、`team-kit/board.json`（69 器件）完全一致。
  - 测点数与集合：`TP1`–`TP15` 共 15 个测点，在 `pcb_1_PCB1_nets.json`、`项目资料/调试验收/测点.csv`、`team-kit/board.json` 三方完全一致。
  - 测点网络与器件中心坐标：全部 15 个测点的网络名、`componentCenter (x, y)` 以及全部 69 个器件中心坐标三方完全一致（`dx = 0, dy = 0`）。
- **检出的非阻断数据差异（已写入 `verify().notices`）**：
  1. **测点焊盘中心 vs 器件中心存在 `0.001 mm` 偏移（15 项）**：`pcb_1_PCB1_nets.json` 中 `TP1`–`TP15` 的 1 脚焊盘中心 `x` 均为 `componentCenter.x + 0.001 mm`（如 `TP4` 器件中心 `(45, 64) mm`、1 脚焊盘中心 `(45.001, 64) mm`，层号 `12` / `Multi-Layer` 通孔），而 `项目资料/调试验收/测点.csv`、`team-kit/board.json` 和 `pcb_1_PCB1_pnp.csv` 记录的均为 `(45, 64) mm`。该 1 µm 偏差来自 EDA mil-mm 换算舍入，模块在所有返回结果中严格区分 `componentCenter` 与 `padCenter`。
  2. **`pcb_1_PCB1_nets.json` 未列入 `manifest.json`**：`manifest.json` 的 `pcbs[0]` 与 `files` 列表均未登记 `pcb_1_PCB1_nets.json`，本模块通过同目录相对文件名约定自动定位。
  3. **`manifest.json` 含 11 条宿主机绝对路径**：`manifest.json` 中 `file.path` 为导出机绝对路径，本模块已忽略并统一按相对路径定位文件。
  4. **网表 `component.name` 含 58 条未展开模板**：如 `"={Manufacturer Part}"`、`"={Value}"`，本模块在同目录存在 `pcb_1_PCB1_pnp.csv` / `pcb_1_PCB1_bom.csv` 时自动补充器件型号与封装。
  5. **辅助信息注记（`pcb_1_PCB1_info.json`）**：该文件实际为纯文本格式，且 EDA 统计显示 `测试点: 总计 0`（因 `TP1`–`TP15` 以通孔器件形式放置而非 EDA 原生测试点图元），但实际器件与网表中存在 15 个 `TP*` 测点。

## 未验证项

- **未接入任何真实硬件与仪表**：未连接 DM40A 万用表、松果 CAM、串口或目标测试板实物；所有 `testPointSpec.expected` 仅为 V0.6 静态设计预期，未经上电实测验证，不可据此判定 F2 或其他故障。
- **未运行嘉立创 CLI 导出**：仅对仓库现有离线快照 `viewer-prototype/exports/hackflows/` 及合成测试夹具进行核验，未触发 A1 重新导出流程。
- **未验证真实多 PCB 工程与底面器件（Bottom）导出样本**：当前 `hackflows` 样本仅包含单 PCB（`PCB1`）且 69 个器件全部位于顶层（`layer=1`），底面翻转坐标（`100 - x`）与多 PCB 切换留待后续真实样本与 A3/D3 联调验证。
- **未进行主项目控制台集成**：按任务单边界，仅在 `viewer-prototype/board-query/` 交付独立模块，未修改 `viewer-prototype/server.js` 或控制台页面。
