# Hackflows 语音工作台

在仓库根目录运行 `./workbench/start.ps1`。需要 Node 24+、viewer-prototype 已安装依赖、已登录的 DeepSeek Harness 和嘉立创工程。脚本优先读取 OPENAI_API_KEY，否则在终端隐藏输入，回车跳过。默认打开地址为 http://127.0.0.1:3488/live/ 。同一时间只打开一个工作台实例，嘉立创同步端口为 18456。

点击开启全双工，允许麦克风。音频通过 WebRTC 传给 GPT-Live，通话按 API 计费。静音只关闭麦克风，结束通话会释放音轨。关闭声音只影响本地播放。普通插话不会取消后台任务。

## Agent 和操作过程

工作台把文字输入和已完成委派的语音转写原文按顺序发送给 DeepSeek Harness。每轮都使用登录账号额度。首次请求创建会话，后续请求沿用同一线程。刷新或重新载入工程会创建新会话。未登录、超时或离线时显示错误，不在浏览器猜测意图。普通鼠标操作仍可直接使用。

Agent 读取当前工程与界面状态，返回回复、疑点和步骤。底部显示工具调用和逐步操作回执。点击疑点位号可定位元件，复测建议需要结合实物核对。3D 表笔仅供指引，测量保存时需要用户确认。取消会停止等待和未执行步骤，不能撤销已完成动作。工作台只执行 action.json 中声明的操作，不开放 shell 和任意页面脚本。

运行 `node workbench-3d/tests/verify-browser.mjs --live --voice` 用板卡快照、模拟委派事件和模拟 EDA 回执验证浏览器交互。真实语音需另测麦克风、插话和播报。

## 工程数据

默认通过 DeepSeek Harness headless 的只读模式执行。启动时查找 H:/DeepSeek Harness，也可用 DSH_HOME_DIR 指定桌面安装目录，或用 DSH_BIN 指定原生可执行文件。账号由 Harness 管理。每轮发送当前工程拓扑、界面状态、表笔可用坐标、近期测量和相关笔记。不会自动传输 CAM 视频或麦克风原始音频给 DeepSeek。全双工音频仍使用 GPT-Live，需要 OPENAI_API_KEY。设置 HACKFLOWS_AGENT=codex 后重启可使用原 Codex 路径，不自动回退。

3D 表笔按当前工程网表与贴片表逐点校验，整板未匹配参考设计时不复用旧设计预期。运行 node workbench-3d/tests/verify-browser.mjs --connected --harness 可用实际工程和账号演示 VCC 对 GND，测试只移动虚拟表笔。

设置 HACKFLOWS_AGENT=codex 后，真实 Codex 验证会使用已登录账号额度。在根目录执行 `node workbench/verify-codex.mjs` 测试自动创建和恢复会话、跨轮工单号、证据和网络查询，或加 `--mcp` 只测工具。执行 `node workbench-3d/tests/verify-browser.mjs --live --codex` 测试浏览器选点与模拟 EDA 回执。均使用测试工程与内存数据库。

工作台载入工程后创建会话，使用 Node 内置 SQLite，Windows 默认保存到 %LOCALAPPDATA%\Hackflows\memory.sqlite。每次重新加载工程创建新会话。以工程 UUID、PCB UUID、元件和引脚、BOM、测点预期的内容摘要隔离版本。未登记实物编号，同版的不同实物需自行核实。采样可批量写入，确认记录立即提交。退出时尽力补交未发送的数据，异常退出可能损失最后一批。数据库包含调试信息，请按本地私有资料管理。

- 选中 TP4 后说“TP4 设计预期”“TP4 测量记录”“记一笔 复查复位电阻”“查看笔记”“上次记录”。这些请求也会发给当前 Agent。上次指相同设计最近有确认、错误、笔记或结论的另一会话。
- 点击“导出 JSON”获取当前焦点的分析数据。示例见 TP4.example.json，含模拟事件。导出只含摘要，不含完整采样日志。
- “分析 TP4 测量记录”触发一次 Agent 请求。需要历史证据时可附带 previous。Agent 收到的数据可能包含选中器件 BOM、笔记及测量值。纯分析回复作为 analysis 独立存储。
- HTTP 接口均为同源 POST，要求 X-Hackflows 为 1。/voice/start 接收工程 version 返回 id，/voice/events 接收 sid、events 数组，/voice/packet 和 /voice/agent 接收 sid、command、context.selected 和 context.current。agent 内部构造同一格式，前端无需预先请求 packet。
- hackflows.context.v1 中 sid 为调试会话，board 为工程版本摘要，until 为截止游标。point 是预期，current 为未确认样本，events 最多 12 条相关事件，status 最多 4 条全局状态（指定测点时），previous 默认空。cursor 为本地证据编号，time 为毫秒。mock 为回放或模拟，live 为仪表来源。只有 measurement 表示已确认，error 不替换为零。模拟文件导入仅用于离线测试。
- 运行 node --test workbench/memory.test.mjs 检查回放、冲突、持久化及查询开销。


## 前台直调与全双工委派

在 /live/ 页面加载后调用 window.hackflowsAgent。页面文字输入、语音委派和程序直调共用当前调试会话，按提交顺序处理。结束通话只取消该通话的任务。每次实际派单均使用当前 Agent 的账号额度。

~~~js
const agent = window.hackflowsAgent
const off = agent.subscribe(task => console.log(task.source, task.id, task.status, task.progress))
const task = agent.submit(command)
const current = agent.getTask(task.id)
// 可选 task.cancel() 或 agent.cancel(task.id)
const result = await task.result
off()
console.log(result.status, result.message, result.suspects, result.receipts)
~~~

只需要最终结果时用 await agent.invoke(command)。agent.getContext() 返回当前页面上下文副本。source 分为 voice、text、api。状态包括 queued、running、executing、cancelling、completed、failed、cancelled。失败和取消也返回任务对象，读取 status 和 error 判断。任务列表保留在当前页面内存中，超过 60 项后逐步淘汰已结束的任务。

同源 POST /api/agent 与 /voice/agent 共用后端。请求头 Content-Type 为 application/json，X-Hackflows 为 1。浏览器自动设置 Origin，本机服务调用时须提供与地址一致的 Origin。不要将服务转发到公网。

~~~js
const response = await fetch('/api/agent', {
  method: 'POST',
  headers: {'Content-Type':'application/json','X-Hackflows':'1'},
  body: JSON.stringify({command, context: window.hackflowsAgent.getContext()})
})
const plan = await response.json()
~~~

HTTP 调用返回 Agent 回复、步骤和疑点，不自动操作页面。需要工程证据时传入 /voice/start 返回的 id 作为 sid。没有 sid 时只使用提交的上下文。需要在当前工作台执行步骤、同步表笔或订阅进度时，使用上面的浏览器接口。
