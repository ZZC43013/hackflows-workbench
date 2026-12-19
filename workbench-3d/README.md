# workbench-3d · 嘉立创 3D 查看器与主工作台接入包

## 本机合并版

在工程根目录运行 `node workbench-3d/demo/server.mjs`。合并服务复用 `viewer-prototype` 的 npm 依赖、仪表和 CAM 界面，以及 `hackflows-eda-extension` 的 0.6 桥。请保留这些相邻目录。

- [工作台](http://127.0.0.1:3488/live/) 会连接嘉立创专业版。只打开一个工程窗口，选中目标 PCB 标签页。首次同步会使用本机端口 18456，请勿同时运行旧版自动预览服务。
- 在嘉立创选择器件可同步高亮。工作台默认启用点选跟随，取消勾选可关闭自动回定位。仪表和 CAM 需要单独连接。
- 修改设计后点击“重新同步”。网表和 BOM 来自导出快照，选中状态实时联动。交互同步跳过 PCB PDF、STEP 和交互式 BOM。
- 若 OBJ 缺失，仅对名为 hackflows 且器件、引脚、走线、过孔、BOM 和贴片坐标与样板匹配的工程允许复用模型。缓存标记表示几何来自旧导出，无法确认仅修改模型或板框的变化。
- [模拟联调](http://127.0.0.1:3488/demo/) 继续使用模拟宿主和模拟 EDA。下文的模拟验证记录仅适用于该入口。

运行 `node workbench-3d/tests/verify-browser.mjs --live` 可以用模拟心跳检查合并界面。启动合并服务并打开嘉立创后，使用 `--connected` 检查真实连接和模型加载。

---

## 一、目录结构与外部相对路径依赖

可移植的挂载模块位于仓库根目录 `workbench-3d/`，核心模块无需安装第三方 npm 包。

```text
workbench-3d/
├── index.js                     # 浏览器/Node 统一导出入口
├── mount-model.js               # 核心挂载模块：mountModel({ container, host, manifest, ... })
├── sync-engine.js               # 纯状态与宿主双向同步引擎（零 DOM 依赖，可单测）
├── eda-adapter.js               # 嘉立创桥接适配器（支持 off / mock / injected 三模式）
├── express-attach-example.cjs   # Node/Express 4 同源路由与可选真实桥接入示例
├── demo/
│   ├── server.mjs               # 独立回环联调服务（默认端口 3488，拒绝 3456/3468/18456/18457）
│   ├── index.html               # 模拟主工作台联调页（#model-slot + 模拟仪表/CAM/语音 + 模拟 EDA）
│   ├── demo.js
│   └── demo.css
├── tests/
│   ├── integration.test.mjs     # node --test 合同与状态机单元测试
│   └── verify-browser.mjs       # Chrome CDP 双分辨率 (1366×768 / 1920×1080) 端到端验证脚本
├── review/
│   ├── e2e-report.json          # 自动化浏览器验证报告
│   └── screenshots/             # 真实完整视口截图
├── STATUS.md                    # 里程碑与验证进度记录
└── README.md                    # 本文档
```

### 运行时只读依赖（相对仓库根目录）

| 相对路径 | 用途 | 是否拷贝 |
| --- | --- | --- |
| `viewer-prototype/public/` | 复用校准后的 3D 查看器入口 (`index.html?embed=1`)、`app.js`、`reference-material.js`（嘉立创蓝校准）、`selection-pass.js`（描边）、`inspector-ui.js`、`inspector-ui.css`、`component-model.js` | 否（同源静态映射） |
| `viewer-prototype/node_modules/three/` | 映射为 `/vendor/three/` 供查看器 importmap 使用 | 否 |
| `viewer-prototype/exports/<id>/` | 读取 `manifest.json`、`*_nets.json`、提取后的 OBJ/MTL、Gerber SVG、BOM/PnP | 否 |
| `viewer-prototype/board-query/parsers.js` | 服务端只读解析 `项目资料/调试验收/测点.csv`、BOM/PnP | 否 |
| `Hackflows-workbench/mock-host.mjs` | 联调示例与单测引用的主工作台 v1 模拟宿主 | 否 |
| `hackflows-eda-extension/workbench.mjs`、`attach.cjs` | **可选**：仅在主工作台显式启用真实嘉立创桥时导入/挂载 | 否 |

---

## 二、同源路由与最小后端接入补丁（Express 4）

3D 查看器以同源 iframe (`/?embed=1` 或 `/viewer-3d/?embed=1`) 运行；`mountModel` 会强制校验 `viewerUrl` 与主页面同源，并在 `message` 监听中双重验证 `event.origin === window.location.origin` 与 `event.source === iframe.contentWindow`。

### 必需同源路由

| 路由 | 映射目标 | 说明 |
| --- | --- | --- |
| `GET /workbench-3d/*` | `workbench-3d/` | 接入模块 ES 文件 |
| `GET /` 或 `/viewer-3d/*` | `viewer-prototype/public/` | 3D 查看器静态文件（含 `?embed=1`） |
| `GET /vendor/three/*` | `viewer-prototype/node_modules/three/` | Three.js 模块 |
| `GET /exports/*` | `viewer-prototype/exports/` | 导出模型与 Gerber（只读） |
| `GET /api/projects` | 只读扫描 `exportsRoot` | 已导出快照列表 |
| `GET /api/exports/:id/bundle` | 读取快照与核验后的 `testPoints` | 供 3D 查看器加载与 `mountModel` 核验 `manifest` |
| `GET /eda/workbench.mjs`（可选） | `hackflows-eda-extension/workbench.mjs` | 仅真实桥启用时需要 |
| `POST /api/eda/status`、`/api/eda/locate`、`GET /api/eda/events`（可选） | `hackflows-eda-extension/attach.cjs` | 仅真实桥启用时挂载 |

### 最小后端补丁（参考 `workbench-3d/express-attach-example.cjs`）

```js
// 在 express.json() 之后、主工作台 SPA 兜底路由之前调用一次：
const { attachWorkbench3dRoutes } = require('../workbench-3d/express-attach-example.cjs');

const wb3d = attachWorkbench3dRoutes(app, express, {
  repoRoot: path.resolve(__dirname, '..'),
  enableRealEdaBridge: false, // 默认关闭；确认 18456 未被占用时再显式改为 true
});
httpServer.once('close', () => wb3d.close());
```

---

## 三、主工作台前端最小粘贴挂载代码

主工作台无需改写 `Hackflows-workbench` 原有合同：未调用 `mountModel` 前 `#model-slot` 保持空槽；调用 `destroy()` 后自动移除监听、停止订阅并恢复为空槽。

```js
import { mountModel } from '/workbench-3d/index.js';

// 1. 读取当前工程的真实 manifest（不得假设 /api/projects 第一项就是当前板）
const bundle = await fetch('/api/exports/hackflows/bundle').then((r) => r.json());

// 2. 显式挂载到主工作台空槽 #model-slot（默认关闭 EDA 桥，可改为 'mock' 或 'injected'）
const model3d = mountModel({
  container: document.getElementById('model-slot'),
  host, // 主工作台既有对象：{ getContext, subscribe, invoke }
  manifest: bundle.manifest,
  viewerUrl: '/viewer-3d/?embed=1', // Express 示例使用子路径，独立 demo 使用根路径
  inspectorModuleUrl: '/viewer-3d/inspector-ui.js',
  inspectorCssUrl: '/viewer-3d/inspector-ui.css',
  showInspector: true,
  hostSupportsClear: false, // 主工作台 v1 无 viewer.clear；若后续实现扩展可设为 true
  eda: { mode: 'off' }, // 可选：'off' | 'mock' | 'injected'
  onStateChange: (state) => {
    // 仅用于宿主 UI 显示同步状态，切勿在此回发 host.invoke
    console.debug('3D state:', state.sync.selectedDesignator, state.eda.statusLabel);
  },
});

// 3. 等待 3D 模型加载与快照 UUID/版本核验完成
const { snapshotVerified } = await model3d.ready;

// 4. 命令式调用（模型仍在加载中时会自动排队，就绪后自动重放最新指令）
// await model3d.focus('TP4');
// model3d.selectNet('RST', '7');
// model3d.focusNet('RST');
// await model3d.clear();

// 5. 切换工程、结束会话或卸载页面时必须销毁，恢复 #model-slot 为空槽
// model3d.destroy();
```

### 返回实例 API

| 方法 / 属性 | 说明 |
| --- | --- |
| `ready` | `Promise<{ ok, snapshotVerified, verification, state }>`，模型就绪且快照核验结束后兑现 |
| `focus(ref, opts?)` | 在 3D 中聚焦指定位号；加载中自动入队，快照不匹配时拒绝联动 |
| `clear()` | 清空 3D 选中与追线高亮；若宿主不支持清空则保持宿主 `step_id` 不变并标明状态 |
| `selectNet(net, pad?)` / `focusNet(net)` | 单网追线高亮（区分顶层实线与真实底层虚线）与全网镜头居中 |
| `setXray(bool)` / `setCameraPreset(name)` / `setMaterialMode(mode)` | 控制透视、预设视角与材质（保留校准嘉立创蓝） |
| `locateInEda(ref?)` | 仅由用户显式点击触发的反向 EDA 定位 |
| `getState()` | 返回只读快照 `{ mountId, mounted, destroyed, replacedPrevious, sync, viewer, eda, loadedManifest }` |
| `destroy()` | 移除全部事件监听、`ResizeObserver`、宿主与 EDA 订阅，清空 `#model-slot` 恢复空槽 |

---

## 四、共享状态双向联动合同与可选扩展

### 1. 宿主事件消费与去重规则
- 消费 `Hackflows-workbench` v1 既有事件：`{ v: 1, session_id, board_id, seq, ts_ms, type, data }`。
- **去重**：同 `session_id` 下 `seq <= lastSeq` 的重复事件直接忽略（计入 `sync.dedupedHostEvents`）。
- **会话切换**：检测新 `session_id` 或 `session.ended` / `session.reset` 时，自动将旧会话加入过期集合，清空 3D 选中与旧 `step_id` 镜像，忽略来自旧会话的迟到事件。
- **主工作台 → 3D**：收到 `focus.changed { ref, step_id }` 时，3D 聚焦 `ref`（如 `TP4`）且标记 `source: 'host'`，绝不回发 `host.invoke`。
- **3D → 主工作台**：
  - 用户在 3D 点选/跳转**测点 (`TP1`–`TP15`)**：仅当 `hostRef !== ref` 且快照核验通过时，带唯一 `request_id` 调用 `host.invoke('viewer.focus', { ref }, request_id)` **一次**；宿主随后广播的同 `ref` 回显只更新 `step_id`，不重复触发 3D 选择。
  - 用户在 3D 点选**普通器件（如 `U1`、`R4`、`C7`、`F2`）**：仅更新本地 3D 器件与追线状态（`selectedIsTestPoint: false`），**绝不调用 `viewer.focus`**，不改动宿主 `step_id`，不把旧 `TP4` 当成当前 3D 目标，并在属性栏清晰提示当前宿主测点步骤与 3D 器件的分离状态。
  - **严禁伪造测量**：本模块永不调用 `meter.confirm` 或伪造 `meter.reading`。

### 2. 清空状态与可选 v1.1 扩展合同
- `Hackflows-workbench` v1 合同（`mock-host.mjs`）的 `viewer.focus` 仅接受 `TP1`–`TP15` 且无 `viewer.clear`。
- 默认 `hostSupportsClear: false`：用户清空 3D 选区时，仅清空 3D 视图，`sync.clearState` 设为 `'local_only_host_retained'`，明确提示宿主仍保留原测点步骤且未改动 `step_id`，不发起无效调用。
- **可选扩展（不强求主工作台改写 v1）**：若主工作台未来实现 `host.invoke('viewer.clear', {}, request_id)` 并广播 `focus.cleared`，挂载时传入 `hostSupportsClear: true` 即可自动对接。

---

## 五、失败降级与真实嘉立创桥启用步骤

### 失败与异常降级表

| 场景 | 模块行为 |
| --- | --- |
| 跨域 `viewerUrl` | `mountModel()` 立即抛错拒绝创建 iframe |
| 重复对同一 `#model-slot` 调用 `mountModel` | 自动先 `destroy()` 旧实例再挂载新实例（`replacedPrevious: true`），无监听泄漏 |
| 加载中收到 `focus()` 或 `focus.changed` | 暂存最新指令到 `pendingViewerCommand`，模型就绪且快照核验通过后自动重放 |
| 3D 实际加载快照与预期 `manifest` 不一致（工程名 / UUID / `exportedAt`） | 置 `snapshotVerified = false`，弹出提示横幅，**禁用宿主双向同步与 EDA 反向定位**；3D 仍可安全只读浏览 |
| EDA 离线 / 断线 | 清空在途 `pending` 回执，禁用“定位到 EDA”按钮，**完整保留 3D 独立选点与追线** |
| EDA 版本不匹配 (`HTTP 409`) | 置 `versionMismatch = true` 并禁用反向定位，不自动重试 |
| EDA 反向定位失败 / 超时过期 | 明确展示 `queued → pending → selected / failed / timeout` 全状态，不把 `pending` 当成功，不自动重发 |

### 启用真实嘉立创桥接的步骤（默认关闭）

1. **确认单桥独占端口**：确保没有同时运行 `hackflows-eda-extension/preview.js` 或 `auto-preview.cjs`（避免与 `127.0.0.1:18456` 端口冲突，绝不能同时启动两套桥）。
2. **后端启用**：在 `express-attach-example.cjs` 中将 `enableRealEdaBridge` 显式设为 `true`，并在 `httpServer.once('close', () => wb3d.close())` 释放。
3. **前端注入 `createEdaClient`**：
   ```js
   import { createEdaClient } from '/eda/workbench.mjs';
   import { mountModel } from '/workbench-3d/index.js';

   const model3d = mountModel({
     container: document.getElementById('model-slot'),
     host,
     manifest: bundle.manifest,
     eda: {
       mode: 'injected',
       createEdaClient,
       baseUrl: '/api/eda',
     },
   });
   ```
4. **快照模式优先**：始终使用当前工程导出的单板快照（含唯一 `project.uuid`、`pcbs[0].uuid`、`exportedAt`）；换工程时先 `model3d.destroy()` 再用新 `manifest` 重新挂载。

---

## 六、可复现启动命令、测试结果与截图索引

### 1. 启动本机独立联调示例（默认端口 `3488`，不占用 3456/3468/18456/18457）
```powershell
node workbench-3d/demo/server.mjs
# 打开浏览器访问: http://127.0.0.1:3488/demo/
```

### 2. 运行自动化单元测试
```powershell
node --test workbench-3d/tests/integration.test.mjs
```
- **实测结果**：**5/5 全部通过（0 失败）**，覆盖快照 UUID/版本核验、真实 `mock-host.mjs` 双向联动（`TP4`、`U1` 非测点隔离、`TP2` 单次更新、无 `viewer.clear` 保留 `step_id`）、事件去重、会话切换、加载中指令缓冲、EDA 模拟替身全状态机与可选 `createEdaClient` 注入。

### 3. 运行双分辨率浏览器 E2E 与截图采集（独立端口 `3491`）
```powershell
node workbench-3d/tests/verify-browser.mjs
```
- **实测结果**：**`ok: true`，0 控制台错误，0 未捕获异常，0 失败 HTTP 请求**（详见 [review/e2e-report.json](./review/e2e-report.json)）。
- 完整跑通：挂载 → 校准蓝色阻焊核验 (`materialMode: "reference"`) → 模拟 EDA 选 `U1`（3D 聚焦、不改宿主步骤、不自动回写）→ `U1.7` 选 `RST` 全网 6 端点 + 底层透视 → 跳 `TP4` 同步宿主一次 (`s1`) + 模拟 `meter.confirm` (`0.02 V`) + 用户点击反向定位 (`pending → selected + zoomed`) → 宿主选 `TP2` (`s2`) → 模拟 EDA 离线保留 3D 独立点选 `R4` → 重复挂载自动替换旧实例 → 卸载恢复 `#model-slot` 空槽 (`childNodes = 0`)。

### 4. 双分辨率完整视口截图索引

| 截图文件 | 视口尺寸 | 验收内容 |
| --- | --- | --- |
| [review/screenshots/demo_1366x768_01_u1.png](./review/screenshots/demo_1366x768_01_u1.png) | `1366 × 768` | 无横向溢出；保留校准蓝色阻焊与实体描边；模拟 EDA 选 `U1` 聚焦 3D 且宿主保持未选测点 |
| [review/screenshots/demo_1366x768_02_rst_full.png](./review/screenshots/demo_1366x768_02_rst_full.png) | `1366 × 768` | `U1.7 → RST` 全网追线（顶层橙实线 19 / 底层青虚线 10 / 3 过孔 / 6 端点）与底层透视 |
| [review/screenshots/demo_1366x768_03_tp4_sync_eda.png](./review/screenshots/demo_1366x768_03_tp4_sync_eda.png) | `1366 × 768` | 跳转 `TP4` 同步宿主 (`TP4 / s1`)、模拟读数 `0.02 V` 与设计预期 `约3.3V` 分离、反向定位回执 `selected (zoomed)` |
| [review/screenshots/demo_1366x768_04_unmounted_empty_slot.png](./review/screenshots/demo_1366x768_04_unmounted_empty_slot.png) | `1366 × 768` | 卸载后 `#model-slot` 恢复为空槽 (`childNodes=0`)，主工作台右侧仪表/CAM/语音区不受影响 |
| [review/screenshots/demo_1920x1080_01_u1_rst.png](./review/screenshots/demo_1920x1080_01_u1_rst.png) | `1920 × 1080` | `1920×1080` 无溢出；明确标示“当前 3D 查看普通器件 U1（非测点）；宿主步骤仍为 TP2 (s2)” |
| [review/screenshots/demo_1920x1080_02_tp4_sync.png](./review/screenshots/demo_1920x1080_02_tp4_sync.png) | `1920 × 1080` | `1920×1080` 下 `TP4` 轮廓高亮、双向同步与模拟 EDA 反向定位回执 |

---

## 七、未验证边界

1. **未合入生产主工作台成品页面**：当前仓库 `Hackflows-workbench/` 仅含协议文档、样例与 `mock-host.mjs`，无主工作台成品源码；待主工作台前端页面建成后按本 README 第三节粘贴挂载并实测。
2. **未向真实嘉立创桌面桥 (`127.0.0.1:18456`) 发送指令**：按任务单边界，全部单测与浏览器 E2E 均使用内存替身 `createMockEdaClient`；真实扩展连接、桌面选区同步与缩放回执需在主工作台启用 `attach.cjs` 后按第五节单独实测。
3. **未连接真实硬件设备**：未接入真实 DM40A 万用表流 (`127.0.0.1:8766/stream`)、松果 CAM 或实物电路板，亦未运行嘉立创 CLI 自动导出。
4. **未实测真实多工程在线切换界面**：当前磁盘 `viewer-prototype/exports/` 仅有 `hackflows` 一份导出包，多工程切换与快照不匹配锁死已在 `integration.test.mjs` 通过合成 manifest 完整单测覆盖。

## 接入复核

从仓库根目录运行 `node workbench-3d/tests/verify-browser.mjs --express` 可单独验证 Express 接入。此模式保留主页面根路径，将查看器放在 /viewer-3d/，沿用模拟宿主和模拟 EDA。测试覆盖 TP4 测量条件、单次步骤同步和卸载，结果见 [Express 报告](review/express/e2e-report.json)。模型数据来自 viewer-prototype/exports，测点表位于仓库根目录。复制到其它工作区时请同步更新查看器前端文件以保留相对资源路径。
