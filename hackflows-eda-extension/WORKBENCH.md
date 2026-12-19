# Hackflows Bridge 工作台接入

PCB 和原理图由嘉立创展示。工作台接收选择事件，通过接口下发定位、多选和网络高亮命令。

## Node / Express

复制 attach.cjs、hub.cjs、eda-bridge.js 到同一个后端目录。Node 22 + Express 4。在 express.json() 后、静态页面兜底前执行一次。exportsRoot 指向包含 hackflows 文件夹的绝对路径。

```js
const bridge = require('./attach.cjs')(app, express, exportsRoot);
httpServer.once('close', () => bridge.close());
```

同一台电脑可启动多个工作台进程，每个宿主使用不同网页端口。所有后端升级以上三个文件并重启，扩展只连一次。首个进程监听 127.0.0.1:18456，后续进程使用本机 HTTP Upgrade 加入，入口退出后自动重新竞选。旧版独占服务不支持加入。仅适用于可信本机，进程间无身份认证，同步数据会分发到各本机桥接进程，再由各自的工程和 PCB 校验过滤。

每个工作台独立加载快照并使用自己的 version。同一活动板可同时接收选择，各工作台各允许一个待处理命令，共享入口一次下发一条。高并发可能超时，检查各自的 outcome。切换入口不保证恢复执行中的命令，请核对选区。运行 node --test tests/shared.test.cjs 验证。

## 浏览器

把 workbench.mjs 作为静态模块提供。manifest 来自当前 bundle。切换工程或卸载面板时调用 stop() 并清空本地状态。将 renderStatus、showError、viewer、button 替换成宿主对象。查看器就绪后再订阅。

```js
import {createEdaClient} from './workbench.mjs';
const eda = createEdaClient(bundle.manifest);
const stop = eda.watch((state, changedRef) => {
  renderStatus(state);
  if (changedRef) viewer.selectComponent(changedRef, {focus:true});
}, showError);
button.onclick = async () => {
  const ref = viewer.getState().selectedDesignator;
  if (!ref) return;
  try {
    const {outcome} = await eda.locate(ref);
    console.log('等待回执', outcome.id);
  } catch (error) { showError(error); }
};
```

watch 每 650 ms 读取最新状态，同一事件只通知一次。断线不清空用户的 3D 选择。不要从选择回调自动调用 locate，以免循环。可用 panel.js 参考现有 iframe 适配方式。

## HTTP v1

POST JSON，头 X-Hackflows 值为 1。两接口都传 project、pcb、version，取 manifest.project.uuid、manifest.pcbs[0].uuid、manifest.exportedAt。

- /api/eda/status 读取状态。event 为 null 或 {id,ref}，只保留最新单选。
- /api/eda/locate 加传 ref，如 U1。返回 pending 只表示已接收。按 outcome.id 匹配后续 status。outcome.state 为 pending、selected、failed 或 timeout。zoomed 表示缩放 API 是否返回成功。离线时 outcome 可清空，禁止自动重发。
- /api/eda/sync 仅扩展使用。900 ms 轮询，4 秒指令过期，4.5 秒离线。空选、多选不触发定位。
- 403 检查来源和请求头。409 检查快照、连接和在途指令。422 位号未知。423 已有 EDA 会话。503 快照缺失或无效。

读取 hackflows/manifest.json 和 hackflows/pcb_1_PCB1_nets.json。工程路径变化可能改变 UUID。正式接入应从目标工程重新导出快照，不能只按 PCB 名称绑定。当前不检测尚未导出的设计变更。

## 验收记录

- node --test contract.test.cjs 通过。实测双端口、SDK 订阅、回执匹配、锁定第二客户端、拒绝来源和错误板、未知器件、重复请求。
- node smoke.js 通过。Chrome 和工作台临时副本，加载 69 个器件，模拟 EDA，验证 TP4 测点、U1 回执、超时和离线。
- node real-test.js <独立测试会话 UUID> 通过。仅供已在工程副本中打开 PCB1 的隐藏测试会话，改变测试选区。4.1.128 CLI 执行 eext 内入口，先核对 PCB UUID 和 69 个位号、中心坐标（误差小于 0.01 mm），再给临时快照绑定副本 UUID。真实 HTTP 上报 TP4，反向选中 U1，读取选区及缩放回执成功。未测试 GUI 导入、菜单注册、扩展权限与长期运行。三组测试依次运行，避免端口冲突。


## 自动导入预览（独立运行）

在 hackflows-eda-extension 中运行 node auto-preview.cjs，浏览器打开 http://127.0.0.1:18456/console.html 。与旧 preview.js、attach.cjs 共用端口，三者不要同时启动。需要相邻 viewer-prototype 的脚本、模板和依赖，以及嘉立创专业版 CLI。扩展包仍为 0.2.0，只有双向选中需要菜单连接。自动导入由本机服务使用 CLI 完成。只在可信本机工程使用。

- 页面每秒 POST /api/auto，发送 X-Hackflows 值 1 和 JSON 空对象。返回 message、busy、version、errors 或 error。请求体带 refresh 为 true 时安排重新导出。浏览器停止轮询约 7 秒后不再安排新的探测，正在执行的导出仍会完成。
- 每 3.5 秒寻找唯一用户窗口。会话、项目或单板 UUID 变化时触发一次导出。不支持多 PCB 和多窗口。使用中会依次打开原理图页和 PCB 页，完成后通常停留在 PCB。无需保存或重新选择工程包。导出期间请避免切换工程。相同标识下的设计改动需要点重新同步。
- 自动模式的数据目录为 exports/active。加载 GET /api/exports/active/bundle，按 version 变化重建查看器，清除旧任务与测量状态。失败时保留上次文件，禁止把它当新板使用。调用 eda-bridge.js 注册函数时第四参数传 active。自动模式独立于默认 attach.cjs，不能同时注册两套桥。panel.js、auto-panel.js 的拼装见 auto-preview.cjs。
- 临时目录位于系统 TEMP 下 hf-follow-*，包含设计数据、旧快照及生产文件，未自动清理。预览不接真实仪表。正式合并前应加入快照保留策略、对参考板的版本核验和多板选择器。
- 验收脚本 node auto-test.cjs 18456 需要 playwright-core 与 Chrome，针对 69 器件的 hackflows 检查 modelLoaded、3D 选项卡和 TP4。勿在其它项目执行此测试。
## 0.3 原理图、PCB 与 AI 定位

在本机启动 node auto-preview.cjs 并保持工作台页面打开。预览通过 CLI 探测当前文档，已安装 0.2 的用户无需立即重装。自动模式忽略旧协议的抢占请求。独立使用扩展时请更新 Hackflows-Bridge.eext 并在原理图或 PCB 菜单连接。CLI 轮询和扩展同时存在时新版扩展优先。关闭预览页面可停止 CLI 自动轮询。首次启动可能触发全量导入。

AI 宿主注册 agent-tool.mjs 导出的 definition，执行器用 createLocateTool(bundle.manifest, 'http://127.0.0.1:18456/api/eda')。工具名 eda_locate_component，参数 {"ref":"C7"}。浏览器预览也可调用 await window.hackflowsEda.locate('C7')，本机命令行可运行 node locate.mjs C7。仅在用户请求定位时调用。切换工程后重建工具，不能复用旧作用域。当前页必须包含唯一目标位号。只选择与缩放，不改图纸。终态 selected 代表回读选区确认，zoomed 表示区域缩放 API 成功。不要将 pending 报为成功。source 为 schematic 或 pcb，page 为图页 UUID。语音 Agent 的工具注册由工作台宿主完成。

单选原理图器件按位号匹配 3D，不处理网络文字、多选或跨页自动搜索。3D 自动对焦范围以板尺寸为基准，EDA 用区域缩放。auto-preview.cjs 包含工作台副本的相机改动及浏览器入口，正式合并时需要带上对应逻辑。nav-test.cjs 在端口 18457 的隔离副本验证原理图 C7 → U1 及 PCB R4 → C7。CLI 真实接口和 3D 选中状态通过，扩展管理器安装新版后仍需菜单验收。

## 0.4 整板视野与低延迟联动

运行 auto-preview.cjs 使用独立副本。默认选择只改变高亮，保持相机姿态。手动放大选中后用整板回到模型默认视角。正式合并需移植 auto-preview.cjs 中的 fitBoard、focusSelected 及禁止自动聚焦的修改。PCB 反向定位优先 zoomToBoardOutline，原理图保留区域定位。

GET /api/eda/events 为同源 SSE，仅发送更新提示。接收后仍按工程 UUID、PCB 和快照版本调用 status。预览 CLI 在工作台活跃期间连续读取，间隔约 85 ms，每批最长 150 秒，停止工作台心跳后约 7 秒结束。扩展独立轮询改为 100 ms。

perf.cjs 在隔离原理图会话和 Chrome 中以 R4、U1、C7、TP4、U3 测量。起点为 EDA 完成选中，终点为浏览器派发选择事件，不含实际屏幕绘制。初始五次中位 889 ms，最后五次 13、38、28、44、77 ms。调试中出现过 2128 ms 慢样本，不能视为硬实时保证。整板复位、放大和保持镜头均通过测试。
3D 画布交互由 double-click.cjs 在预览副本注入。单击只选中，双击同一器件放大，再双击恢复先前视角。double-click.test.cjs 在 Chrome 中用 U1 验证。

## 0.5 多 PCB 工程

多板工程按活动 PCB 文档 UUID 选择，每次只向工作台发布一块板。切换到已缓存的板子会复用当前会话快照，设计变更请点重新同步。上游工程可有多板，下游 manifest.pcbs 仍只有当前板，不要把整个项目清单直接交给单板 SDK。首次请实际打开 PCB 标签页。原理图通过 parentSchematicUuid 和 parentBoardName 唯一匹配 PCB，遇到无法判定的页面或拼板不推断。多板模式保留原理图页关联，跳过原理图图像、iBOM 和 PCB PDF，避免导出遍历所有文档。PCB、原理图的二维展示由嘉立创负责。支持一个用户编辑器窗口。boards.cjs 负责活动选择与导出模板适配。node --test boards.test.cjs 验证选板及导出中切换保护。multi-ui.cjs 仅用于肌电传感器主控板 V1.0 的 76 器件测试。

## 0.6.0 默认点选跟随（本节优先）

默认开启点选跟随。只接收来自 3D 画布或搜索的手动选择，保留两边视角。切板或销毁 iframe 时解除旧订阅，关闭开关时调用 binding.cancel()。不要同时装载预览 panel.js 和以下绑定。

```js
import {followSelection} from './follow-selection.mjs';
import {createLocateTool} from './agent-tool.mjs';
const execute = createLocateTool(manifest, '/api/eda');
const binding = followSelection({
  viewer: iframe.contentWindow,
  enabled: () => followCheckbox.checked,
  locate: (ref, options) => execute({ref, ...options}),
  onError: console.error
});
// 卸载或换板时调用 binding.destroy()
```

手动按钮和 AI 可传 target 为 current、pcb 或 schematic，view 为 keep、auto 或 detail。示例 await execute({ref:'U1',target:'schematic',view:'detail'})。当前页定位 4 秒过期，跨页 30 秒。跨页按当前板快照关联页的顺序查找，先查当前原理图页。页面可能依次打开。仅选择唯一匹配的位号，不改设计。0.5 旧扩展没有这些新参数，独立扩展模式请更新 .eext。自动预览使用新版 CLI 快速通道。

浏览器实测在隔离嘉立创副本单击 U1、U3，均只有一条指令，选区回读成功且未触发视角缩放；去原理图、返回 PCB、关闭跟随均通过。未验证多页复杂层次图及正式工作台宿主接入。

## 0.7.0 双向选择

同一快照使用一个 createEdaClient 实例。status() 返回 online 且 controls === 1 后可用下列操作。每条命令返回 pending，使用 watch 比对 outcome.id，收到终态后再发下一条。不要自动重试。

- selectComponents(['U1','U2']) 在当前 PCB 或原理图页选择 2 至 64 个不重复位号，保持视角。每个位号在当前页必须唯一，成功状态 selected。单选仍用 locate('U1',{view:'keep'})。
- highlightNet('RST') 和 unhighlightNet('RST') 仅对当前 PCB 快照内网络生效，成功状态 highlighted 和 unhighlighted 表示嘉立创 API 返回成功。
- watch 的第一个参数包含 event。按 event.id 去重，读 event.ref（单选）、event.refs（多选）或 event.net（单个带网络的 PCB 图元）。空选择为 null。第二个参数仅用于旧单选。来自 EDA 的选择不要回发。网络高亮回执和图元选中事件相互独立。
- 412 表示扩展能力不足，422 请检查网络、活动页类型或位号。切页或读回不一致时检查 outcome.state 和 reason。

运行 node --test tests/v07.test.cjs 默认使用模拟同步。仅在隔离测试副本中打开 Hackflows PCB 后，设置 HF_ISOLATED_SESSION 为该 CLI 会话 ID 可在 18457 运行实测，会改变选中项和 RST 高亮。

## 0.8.0 选择与高亮

更新扩展包、桥接服务、workbench.mjs 和预览脚本。auto-preview.cjs 和 preview.js 通过 selection.cjs 在临时副本上接入 3D 选择与轮廓绘制。原工作台源码保持不变。旧预览进程仍运行旧代码。

- 默认单击选中器件。Ctrl、Shift 或 Command 加单击可添加或移除器件，最多 64 个。最后一个器件用于详情展示。仅对当前 PCB 或同一原理图页发送多选。多选跨页不会自动切换。
- Alt 加单击按可见面投影拾取有网络的焊盘、走线或过孔，密集区建议切换正视图。走线和过孔按网络高亮，不提供单段编辑。网络下拉框用于直接高亮指定网络，清空选择会同时请求取消由新版桥接发起且仍有记录的网络高亮。
- status().pads === 1 表示支持 selectPad('U1','7') 和 clearSelection()。焊盘仅支持 PCB，按快照及当前图纸唯一匹配位号、编号和网络，回执 selected 或 failed。清空成功回执 cleared。状态的 highlight 表示桥接发起的网络高亮，event.ref、event.pad、event.net 可组合表示焊盘。原生网络高亮没有图元选区时，无法仅靠读取选区识别。
- 前端用 event.refs 调用 viewer.selectGroup(refs)，用 event.pad 调用 viewer.selectComponent(event.ref,{source:'eda',focus:false,selectedPad:event.pad,activeNet:event.net})，纯网络调用 viewer.selectCircuit(event.net)。空选区用 viewer.selectGroup([])。这些新增方法由预览适配器提供，宿主需自行接入。工作台反向使用 SDK 的 selectComponents、selectPad、highlightNet、unhighlightNet、clearSelection。等待 outcome.id 匹配且结束后再发送下一条。
- 测试使用 node --test tests/v07.test.cjs tests/selection-ui.cjs。UI 测试需要 playwright-core 和本机 Chrome，使用隔离端口，不向真实 EDA 发送命令。

## 0.9.0 网络联动与并发

本节更新 0.7 的网络操作范围。更新扩展包以及 attach.cjs、hub.cjs、eda-bridge.js、auto.cjs、index.js、workbench.mjs。预览另外使用 selection.cjs、panel.js、auto-preview.cjs。已加载的浏览器页面须刷新。

### 网络查询

在已加载快照上调用 await client.circuit('RST')。等价接口为同源 POST /api/eda/circuit，JSON 包含 project、pcb、version、net，沿用 X-Hackflows 请求头。查询无需 EDA 在线，返回 net、refs、pins（ref、pad、x、y、layer）、tracks 和 vias，后两项为数量。查询快照版本不符返回 409，网络不存在返回 422。

### 双向选择

status().circuit === 1 表示当前扩展支持原理图网络联动。highlightNet(net) 作用于活动页，在 PCB 使用高亮 API，在原理图选中本页同名导线，通过导线几何和网络回读核验。unhighlightNet(net) 在原理图仅在选区仍是该网络导线时清除。切换页后需要重新选择。未命名线和仅有图形的对象无法通过网名映射。原理图多选要求所有位号在同一页且唯一。

3D 中选择网络会显示走线、端点和最多 64 个关联器件的轮廓，不会把首个端点当成单选。点击“选关联器件”把网络转换为器件选区，同一时间只下发一条命令，等待回执后再操作。Shift 拖动按器件中心的屏幕投影框选，可覆盖背面器件。Ctrl + Shift 拖动追加，反选以当前板全部器件为范围。结果超过 64 个时保留原选区。网络高亮与器件选区是两种操作，不能将一次选中解释为所有页面都已变更。

### 多工作台

新版自动预览用共享入口为同一会话分配 CLI 轮询权，空闲轮询由 Node 等待 85 ms，命令和确认不额外等待。订阅 /api/eda/events 期间保持跟随，后台页面仍可能受浏览器节流影响。各工作台用自己的 UI 端口，环境变量 HF_UI_PORT 可以指定固定端口，18456、18457 保留。旧版独占桥不提供轮询协调能力。

回归测试使用 node --test tests/shared.test.cjs tests/schematic.cjs tests/selection-ui.cjs。设置 HF_ISOLATED_SESSION 后 schematic.cjs 会实际打开首张原理图并改变选区，只能指向隔离的 Hackflows 测试副本。

## 1.0.0 嘉立创内实物调试

启动步骤见 [README](README.md)。扩展通过 18459 的 /api/auto 获取版本。所有 /api/debug/* 接口采用本机 JSON POST，携带 X-Hackflows 头值 1，工程作用域字段为 project、pcb、version，禁止跨域。若嵌入其它宿主，先挂载 JSON 解析器，再用 require('./debug-host.cjs').install(app,exportsRoot) 挂载路由。目录为 exportsRoot/active。不要暴露给外部网络。

- /api/debug/board 读取当前版本的器件位号、坐标、层。/api/debug/analyze 接收 ref，返回 summary 和 suspects 数组，元素为 ref 与 reason。只接受本器件及已发送的相邻器件，最多 12 处。结果为建议。仪表读数只有当绑定一致，且目标器件连接到该网络时才会加入分析。运行前请确保允许向所配置的 AI 提交这些信息。
- /api/debug/meter 使用 page、net、token 和 action 字段。start 只读连接 DM40A，read 轮询，stop 释放连接。默认使用 %LOCALAPPDATA%/Hackflows/meter-venv/Scripts/python.exe，可用 HF_METER_PYTHON 指定解释器，需安装 bleak，并保留同级 assistant 和 dm40a_refs 目录。HF_DM40_ADDRESS 可覆盖设备地址，默认沿用项目驱动。不要同时启用其它独占仪表程序。读数必须为 AC Voltage 或 DC Voltage、单位 V 或 mV。超过 2.5 秒的数据不显示。面板内停止或切换页面后停止读数。异常退出时可能遗留临时标记，请勿将静止的画面当作实时测量。
- 从工作台后端调用 workbench.mjs 的 publishCameraFrame(manifest, image, points, 'http://127.0.0.1:18459/api/debug')。image 为 JPEG data URL，长度最多 1800000 字符，points 为四个不同器件的 {ref,u,v}，原点为图片左上角，u、v 在 0 到 1 之间。四点不可共线，尽量覆盖板面。若直接从浏览器调用，须与调试服务同源。/api/debug/frame 接收帧，/api/debug/camera 仅返回同一快照的最近 30 秒内的帧。照片标定和投影在扩展面板本地完成。照片不会自动提交 AI。视角变化需要重新标定，平面投影不处理高度差。
- 打包运行 node build.js。测试运行 node --test tests/native.test.cjs tests/debug-ui.cjs，浏览器测试需要可解析的 playwright-core 和 Chrome。HF_ISOLATED_SESSION 只能指向隔离的 Hackflows 工程，测试会改变原理图选区、创建和清除临时标记。测试中的 AI 和仪表为桩数据。
