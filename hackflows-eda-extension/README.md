# Hackflows Bridge 1.0.0 联调版

本地服务与扩展安装包配套使用。运行环境包含 Node.js、同级 viewer-prototype 及其依赖、嘉立创专业版和 CLI。只打开一个嘉立创工程窗口，可同时连接多个工作台。

1. 在此目录运行 `node debug-start.cjs` 并保持终端开启。调试工作台固定监听 127.0.0.1:18459。
2. 在嘉立创扩展管理器导入 [Hackflows-Bridge.eext](Hackflows-Bridge.eext) 并启用外部交互。打开目标工程的 PCB，选 Hackflows → 打开调试工作台，首次等待模型导入。此按钮打开本机已运行的服务，无法启动已关闭的 Node 进程。
3. 选中器件后打开 Hackflows → 实物调试面板，点击读取当前选区。选中一个器件时可单击 AI 分析。也可展开器件列表，右键位号后选择 AI 分析。画布原生右键菜单需要宿主提供 insertMenuItem，4.1.128 的隔离脚本没有此接口。
4. Codex CLI 需可运行且已登录。点击分析会提交所选器件、引脚、相邻网络和关联测量值给配置的 AI 服务。AI 不修改图纸。检查结论后在原理图页点击圈出疑点。红圈只标本页唯一位号，未找到的位号不会自动跨页。使用前注意，清理和重绘会清掉该页已有的全部指示标记。
5. 需要实测时，确认万用表电压档及实际表笔对应的网络，选择原理图有名称的导线，点击绑定选中导线并读取。软件无法验证接触点，临时标记不能替代仪表本身。切换表笔前点停止。相机对照可以使用本地照片、拍照或读取已标定的工作台定位帧。

硬件依赖、相机接口及验证方法见 [工作台接口](WORKBENCH.md)。扩展面板由 native.cjs、debug.html 和 project.cjs 通过 build.js 打包。硬件和 AI 服务在 debug-host.cjs，默认只在 debug-start.cjs 启动时挂载。

- 启动预览用 node auto-preview.cjs。每个进程打开终端打印的地址，首选 18458，已占用则自动分配。18456 专供扩展共享，18457 保留给隔离测试。
- 构建扩展用 node build.js。扩展入口为 index.js、extension.json。
- 自动选板和导出见 auto.cjs、boards.cjs。接口见 eda-bridge.js、workbench.mjs、agent-tool.mjs。
- 测试集中在 tests/，运行 node --test tests/boards.test.cjs tests/contract.test.cjs tests/lease.test.cjs 。浏览器联调脚本另需 playwright-core 与隔离会话。
- [开发记录](WORKBENCH.md) 按版本追加，旧版命令中的测试脚本现移至 tests/。
## 2. 工作台需要接的三个接口

| 对接点 | 我方文件 | 工作台处理 |
|---|---|---|
| 工程与选板 | auto.cjs、boards.cjs | 识别当前 PCB，加载对应版本的网表、BOM、坐标与模型。切板时取消订阅、清掉旧选区及旧测量上下文 |
| 器件联动 | eda-bridge.js、workbench.mjs | 订阅位号，单击只高亮，双击放大或还原。定位按钮调用 locate，不从订阅回调反向调用 |
| AI 工具 | agent-tool.mjs | 注册 definition 和 createLocateTool 的返回函数。仅在用户要求定位时执行。用最终回执确认结果 |

### 方式 A：先对接已有快照和扩展

在嘉立创专业版扩展管理器导入 .eext，启用外部交互。打开 PCB 或对应原理图，选 Hackflows → 连接工作台。宿主 Express 4 加载 JSON 中间件后、SPA 兜底前执行以下代码。宿主和扩展桥都只监听本机。

```js
const attach = require('./hackflows-eda-extension/attach.cjs');
const side = attach(app, express, exportsRoot);
httpServer.once('close', () => side.close());
```

默认读取 exportsRoot/hackflows 下的 manifest.json 和同批次 *_nets.json。每个工作台都要使用新版 attach.cjs、hub.cjs、eda-bridge.js，并使用自己的网页端口。同机进程自动共享 18456，旧版独占服务需先升级重启。

### 方式 B：对接自动跟板

auto.cjs 依赖现有导出器，包内不含对方工程。保持同级 viewer-prototype/cli-exporter.js（导出 DEFAULT_CLI_PATH、postProcessExports）和 viewer-prototype/eda-scripts/export-all.js，以及导出器本身的依赖。可用 LCEDA_PRO_CLI 指向 lceda-pro.exe。boards.cjs 会按导出模板中的标记裁剪活动板，模板变动后需要重新验证。auto-preview.cjs 是我们此前的独立联调脚本，另需匹配版本的 viewer-prototype/public、server.js、board-query 和 node_modules；正式工作台不需要运行该脚本。

自动模式也通过 attach.cjs 接入。每个工作台使用独立的导出目录，避免互相覆盖。每个进程只挂载一次。

```js
// root 是专用临时目录内已创建的 exports 子目录，父目录需可写
require('./hackflows-eda-extension/auto.cjs')(app, root);
const side = require('./hackflows-eda-extension/attach.cjs')(app, express, root, 18456, 'active');
httpServer.once('close', () => side.close());
```

浏览器每秒 POST /api/auto，JSON 请求体为空对象，带 X-Hackflows 头值 1。需要强制刷新时传 {"refresh":true}。响应有 message、busy、version、errors 或 error。没有 version 时暂停定位并隐藏旧模型。version 变化时读取 root/active/manifest.json 和同目录文件，由宿主提供加载路由。确保加载版本一致后重建订阅。刷新并非自动保存。临时目录包含设计数据，测试后由宿主清理。

自动模式只跟随一个嘉立创用户窗口。多板工程以当前 PCB 标签页为准，首次请实际打开目标板。按会话、工程 UUID、PCB UUID 缓存，切回已导入板复用缓存。编辑后点重新同步。原理图按父原理图 UUID 与板归属唯一映射。无法确定时要求打开对应 PCB，不按同名位号猜测。多板模式保留关联页清单，跳过原理图图像、iBOM 和 PCB PDF。渲染端始终接收单板快照，manifest.pcbs[0] 是已选中的板。

## 3. 客户端及 AI 调用

```js
import { createEdaClient } from './workbench.mjs';
import { definition, createLocateTool } from './agent-tool.mjs';
const eda = createEdaClient(manifest, '/api/eda');
const stop = eda.watch((status, changedRef) => {
  if (changedRef) highlight(changedRef, {focus:false});
}, showError);
const request = await eda.locate('U1'); // 按钮触发，记录 request.outcome.id
const execute = createLocateTool(manifest, '/api/eda');
// 由 AI 宿主注册 definition 和 execute。调用示例：await execute({ref:'U1'})
// 销毁或切换板时调用 stop()，并撤销旧 execute。
```

highlight、showError 由宿主提供。Node 端调用时 base 需完整的本机 HTTP 地址。AI 工具名 eda_locate_component，参数只接受单个位号。仅在当前 PCB 或原理图页内选中唯一匹配对象。locate.mjs 是自动模式的命令行示例，要求服务另外提供 /exports/active/manifest.json。panel.js、auto-panel.js、double-click.cjs 是交互参考，依赖预览 DOM 或源码标记，不需要将这些脚本直接挂到正式工作台。

## 4. 协议与验收

- POST /api/eda/status、/api/eda/locate 均用 application/json、X-Hackflows 为 1。project、pcb、version 分别来自 manifest.project.uuid、manifest.pcbs[0].uuid、manifest.exportedAt 原字符串。locate 另带 ref。GET /api/eda/events 发送 SSE 更新提示，SDK 自动拉取状态。/api/eda/sync 留给扩展和 CLI。
- online 表示心跳有效。event 含 id、ref、source、page。outcome.id 用于关联回执。pending 只代表排队，selected 才代表回读选中成功，zoomed 单独说明视角操作。failed、timeout 或断线都不能当成功。命令 4 秒过期，4.5 秒无心跳判离线。
- 403 检查来源和请求头，409 检查快照、活动页面和在途命令，422 位号不存在，423 其它会话占用，503 快照不可用。只限可信本机，不要暴露到公网。
- 先测单板 C7 高亮、U1 反向定位、单击不移动镜头及双击还原。再切另一块也有 U1 的 PCB，确认旧命令不落到新板。最后测试切回缓存、手动刷新和断线。
- 已在嘉立创专业版 4.1.128 的 CLI 环境测试双向选中、原理图关联、缩放。8 块 PCB 的实际工程中已验证其中 1 块主控板，Chrome 加载 76 个器件。其余 7 块未逐一验收。曾遇 PCB PDF 超时。0.6.0 扩展管理器全新安装、全部板切换及正式语音 Agent 注册仍需联调。
- 旧版性能抽样从 EDA 选中完成到浏览器选择事件，最后 5 次中位 38 ms，另有约 2 秒慢样本。不是完整导入时间或性能承诺。
- npm test 覆盖选板与关联、切板中止、双端口协议及会话锁。real-test.js、perf.cjs、nav-test.cjs、double-click.test.cjs 是额外联调脚本，需要隔离工程或浏览器环境，部分会改变测试选区。不要在用户正在编辑的会话里直接跑。



