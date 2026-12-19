# Cloud Vision Expert — MiniCPM-V 实时视频分析

原硬件调试工作台（PCB 3D + DM40A 万用表）中的 02 号摄像头浮窗已升级为 Cloud Vision：

- **模型**：ModelBest [MiniCPM-V-4.7-1B](https://platform.modelbest.cn/console/models/MiniCPM-V-4.7-1B)，`https://api.modelbest.cn/v1/chat/completions`，OpenAI 兼容接口。
- **截图通道**：持续监控（`image_url`）和用户提问（`image_url`）；默认 0.5s 截帧/监控调度。
- **实时视频通道**：浏览器用 MediaRecorder 连续录制约 1.5s 的 MP4/WebM 片段，后端通过 `video_url` 发送给 MiniCPM-V。这不是 Qwen 的 WebRTC 全双工会话，也没有麦克风/音频轨道；MiniCPM-V-4.7-1B 没有 Realtime 接口，所以用连续短视频片段保留“实时视频分析”的能力。
- **3D 板卡上下文与表笔引脚**：每次模型请求都附加从工程导出数据提取的结构化 3D 板卡图（76 个器件、505 个焊盘、位号/封装/面/旋转、焊盘号/网络/坐标）。模型可返回 `measuring` 和两条 `probes`，每条需带板卡中的 `net`/`position3d`；后端核对坐标（并可用它消除重复焊盘歧义），缺失或不匹配时回退到板卡精确值；DM40A 当前不算在测量时一律返回 `probes: []`。
- **Qwen 已移除**：后端不再调用 DashScope/Qwen，不再有 `/api/realtime/sdp`、WebRTC 会话或 API Key 配置。旧独立控制台 `http://localhost:8770/vision` 已退役并重定向到工作台。
- **界面**：原工作台布局不变；浮窗默认紧凑，点击 **“AI 分析”** 后显示“告警 / 提问 / 记录 / 实时视频”标签页。

> 安全：ModelBest API Key 只放在服务器端 `.env`，通过 `MODELBEST_API_KEY` 读取；不会下发浏览器、不会写入日志（日志做 `sk-***` 脱敏）。`.env` 已加入 `.gitignore`。

## 1. 启动

```powershell
cd D:\hardware_agent
.\start_workbench.bat
# 或：& 'D:\Program Files\Python312\python.exe' dm40_server.py
```

打开 <http://localhost:8765/>。`dm40_server.py` 会在 8770 启动内嵌的视觉后端（若 8770 已有服务则复用）；`start_vision.bat` 也已改成启动工作台。

1. 点击“本机”或“复用页”接入摄像头。
2. 点击“监控”：截图持续监控，异常进入告警、Canvas 标注和记录。
3. 点击“AI 分析”：展开视觉分析面板。
4. 点击“实时视频”：开始连续短视频片段分析；结果在 **“实时视频”** 标签页查看。再次点击“停止视频”结束。
5. “提问”：立即截取当前画面，使用 MiniCPM-V 截图通道回答。
6. 点击告警、记录或实时视频结果中的“固定结果”，可在画面/详情中定位。

嘉立创 3D 面板仍使用原有的 viewer 后端（18457）。`dm40_server.py` 启动时会自动打开 viewer：优先查找已打开的工程会话；Node 运行时优先使用本机的 Electron/Node 24（Node 26 调 `lceda-pro.exe` CLI 会卡住），并把 viewer 临时目录放在工作区 `logs/viewer-tmp`。EDA 连接状态应在页面上方显示为“EDA · 已连接”。

## 2. 配置

`.env`（只放在服务器端）：

```dotenv
MODELBEST_API_KEY=sk-live-...
MODELBEST_BASE_URL=https://api.modelbest.cn/v1
MODELBEST_MODEL=MiniCPM-V-4.7-1B
# 可选按通道覆盖：
# MODELBEST_MONITOR_MODEL=MiniCPM-V-4.7-1B
# MODELBEST_QUESTION_MODEL=MiniCPM-V-4.7-1B
# MODELBEST_VIDEO_MODEL=MiniCPM-V-4.7-1B

VISION_MONITOR_INTERVAL=0.5
VISION_SNAPSHOT_INTERVAL=0.5
VISION_LIVE_CLIP_SECONDS=1.5
VISION_LIVE_FPS=5
VISION_MAX_CONCURRENCY=2
VISION_MAX_RETRIES=2
VISION_MAX_VIDEO_BYTES=5000000
```

- 模型请求带 `chat_template_kwargs: {"enable_thinking": false}`，避免 1B 模型把输出预算花在推理文本上。
- 图像/视频都以 base64 data URL 传入；服务端会校验 MIME、文件魔数、大小。
- 监控/提问/实时视频共用同一 MiniCPM 网关，最多并发 `VISION_MAX_CONCURRENCY` 个 HTTP 调用。

## 3. 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/vision/config` | 安全配置（模型名、周期、限制；不含 Key） |
| GET | `/api/vision/health` | 配置/模型/会话数 |
| GET | `/api/vision/metrics` | 调用计数与最近请求 |
| GET | `/api/hardware` | DM40A 上下文（可选） |
| POST | `/api/vision/test/connectivity` | 文本 connect/ping 测试 |
| POST | `/api/vision/sessions` | 创建摄像头会话 |
| POST | `/api/vision/sessions/{id}/frame` | 上传最新截图（0.5s 节奏，旧的覆盖） |
| POST | `/api/vision/sessions/{id}/monitor` | 开启/暂停截图监控 |
| POST | `/api/vision/sessions/{id}/ask` | 截图问答 |
| POST | `/api/vision/sessions/{id}/live-video` | 上传短视频片段 → `video_url` 分析 |
| GET | `/api/vision/sessions/{id}/events` | SSE：analysis/alert/active/resolution/error |
| GET | `/api/vision/sessions/{id}/state` | 会话状态、活动异常、历史 |
| DELETE | `/api/vision/sessions/{id}` | 释放会话 |

工作台（8765）通过同源代理 `/api/vision/*` 访问内嵌后端；前端静态模块由 `/vision-assets/*` 提供。

## 4. 实时视频实现

- 浏览器管线把摄像头画面缩小到 640px 宽，以 5fps 绘制到 Canvas；MediaRecorder 从该 Canvas 流录制 1.5s 左右的 MP4（优先 `video/mp4;codecs=avc1`，退化到 MP4/WebM）。
- 录制循环与上传循环分离：只保留最新一个待上传片段；如果模型分析比录制慢，旧片段会被丢弃而不是排队，所以分析始终基于尽可能新的画面。
- 后端 `/live-video` 通过 `video_url` 调用 MiniCPM-V，结果仍走同一套 JSON 校验、活动异常去重、SSE、历史、Canvas 标注。
- 实测 1.5s 片段（~22KB）的端到端返回约 1.7–2.1s；偶发模型 JSON 校验重试会变慢。截图问答实测约 4s 左右。这里假设网络正常；ModelBest 的 1B 模型延迟会波动。
- 该模式没有音频输入；它并非 WebRTC 实时流，而是“连续短视频片段 + 连续异步分析”。实时视频和截图监控在 UI 中可以切换，避免两个持续通道互相抢占/互相老化告警。

## 5. 3D 板卡上下文与表笔引脚

### 5.1 提取方式

数据源是工作台 **3D viewer 当前加载的工程导出** `exports/active`：PCB 网表 JSON、BOM、PnP、3D OBJ。它们由 LCEDA 工程导出，和 3D 面板显示的是同一块板（工程名称/板名来自 manifest；用户给出的 `example/ProDoc_主控板_2026-12-18.epro2` 是同一工程的工程包）。当前板的摘要：

- 主控板 V1.0，76 个器件，505 个焊盘；坐标单位 mm。
- x/y 是导出 3D 模型中的板坐标；T=top，B=bottom；`top_z=0.0`、`bottom_z=-1.75`（来自导出 3D OBJ 的板面高度）；通孔引脚标记 `*`。
- 每个器件写入：`位号|值|封装|面|中心x,y|旋转度|焊盘号:网络@焊盘x,y;...`。
- 同一器件可以有多个相同焊盘号（例如 U2 的 9 个 41 号接地焊盘），板卡图会保留全部条目；后端输出会给出全部候选 3D 位置。
- 导出文件更新时间变化会自动让缓存失效，重新加载板卡数据。

这块 `<board_model>` 会附加到每次截图监控、截图提问和实时视频请求的提示词中；不会发送 42MB 的原始 OBJ。携带板卡上下文后，实测一次图像请求约 **15.3k prompt tokens**；模型接口接受该长度（MiniCPM-V-4.7 支持长上下文）。

### 5.2 结构化返回

模型每次输出都必须带 `measuring` 和 `probes`。未在测量时：

```json
{"measuring": false, "probes": []}
```

在测量时，模型被要求把选中焊盘在 `<board_model>` 中的 `net` 和 `position3d` 一并给出（不再让后端凭空推算）。**后端会核对模型给出的坐标**：只有与板卡中真实焊盘吻合才采用，并可借此区分同一 pin 的多个候选焊盘；缺失或不匹配时回退到板卡精确数据，并在字段里标明来源：

```json
{
  "measuring": true,
  "dm40Measuring": true,
  "probes": [
    {
      "color": "red",
      "component": "U1",
      "pin": "1",
      "net": "PE2",
      "resolvedFrom": "pad",
      "componentSide": "T",
      "layer": 1,
      "side": "T",
      "positionSource": "model",
      "modelPosition3d": {"x": 77.356, "y": 52.065, "z": 0.0},
      "position3d": {"x": 77.356, "y": 52.065, "z": 0.0},
      "positions3d": [
        {"layer": 1, "side": "T", "throughHole": false,
         "position3d": {"x": 77.356, "y": 52.065, "z": 0.0}}
      ],
      "ambiguous": false,
      "confidence": 0.8,
      "evidence": "红色表笔接触 U1 的第 1 脚焊盘"
    },
    {
      "color": "black",
      "component": "Q1",
      "pin": "2",
      "net": "DTR",
      "resolvedFrom": "pad",
      "componentSide": "B",
      "layer": 2,
      "side": "B",
      "positionSource": "model",
      "modelPosition3d": {"x": 64.328, "y": 60.467, "z": -1.75},
      "position3d": {"x": 64.328, "y": 60.467, "z": -1.75},
      "positions3d": [
        {"layer": 2, "side": "B", "throughHole": false,
         "position3d": {"x": 64.328, "y": 60.467, "z": -1.75}}
      ],
      "ambiguous": false,
      "confidence": 0.7,
      "evidence": "黑色表笔接触 Q1 的第 2 脚焊盘"
    }
  ]
}
```

- `positionSource="model"` 表示模型给出的坐标与板卡数据吻合；`"board"` 表示模型没有给出或给出的坐标不匹配，后端用了板卡精确值（并记录 limitation）。`dm40Measuring` 是硬件测量门槛（DM40A 已连接且有有效读数），用于和“模型是否识别出两条表笔”区分开。

- **测量门槛**：DM40A 必须 `connected=true` 且存在 `value`/`numericValue`（后端的 `/api/dm40/status` 上下文）；否则直接 `measuring=false, probes=[]`，模型即使给出引脚也会被清空。
- **数量**：`measuring=true` 时必须恰好两条 `probes`，且不能是同一个位号+焊盘。
- **真实性校验**：位号和焊盘号必须在板卡图中存在；不存在的条目整体清空并记录 limitation。模型偶尔会把网络名写进 pin 字段（如 U1:PE2），后端只在同一器件内该网络唯一时才解析为规范焊盘，并把解析记录写入 limitation；多重匹配会返回多个候选位置。
- 例如 U2.41 有 9 个候选焊盘时，模型未给出坐标则 `ambiguous=true`、`position3d=null`、`positions3d` 给出全部 9 个坐标；如果模型给出了与某一候选焊盘吻合的坐标，后端会选中该候选并消除歧义。
- `measuring=false` 时，提示词也要求模型不要在 summary/observations 中声称表笔正在测量或接触某引脚；但 1B 模型仍可能偶发提到，前端只以结构化 `measuring/probes` 为准，并显示 limitation。

这些 `component/pin/net/position3d` 就是后续在 3D 模型中定位/高亮的数据基础；当前界面会在“提问”“记录详情”“实时视频”结果中显示引脚和坐标，并把相关元件同步高亮到 3D 面板（元件级）。引脚级的 3D 点/标签高亮尚未加入。

### 5.3 3D 元件同步高亮

- **触发**：当界面显示一次带有效 `probes` 的提问答案、历史记录、实时视频或连续监控结果时，前端按 component 去重，通过工作台同源的 3D viewer iframe 调用 `highlightComponents([...])`。
- **渲染**：viewer 的 selection pass 支持多个器件包围盒；手动/EDA 选中仍用普通遮挡高亮，表笔元件则用独立的 **穿透高亮（x-ray）**。因此即使元件在 PCB 背面、当前 3D 视角朝上，也会在对应位置显示描边；两个表笔落在不同器件时会同时显示，且不会清除手动/EDA 选中。
- **生命周期**：当 DM40A 仍在测量（`dm40Measuring=true`）时，单帧没有识别出表笔不会立刻清掉上一条已确认高亮；只有 `dm40Measuring=false`、开始/停止摄像头、清除固定结果，或用户显式选中一个没有 probes 的历史结果时才会清除。3D iframe 自身重载后会重新应用当前高亮。
- **范围**：提问、历史记录选择、实时视频和连续截图监控都会按最新 `probes` 同步；实时视频的瞬时空结果按上面的 sticky 规则保留，避免“总是不高亮”。图上的相机不会自动移动，以免打断用户查看。
- **验证**：实测中模型给出的有效表笔结果多在 PCB 背面（Q1/Q2 等，`componentSide=B`），旧版顶视图看不到高亮；加入穿透高亮后，顶视图也能看到 Q1/Q2。用调试注入 U1/U2 两条 probe 时两个器件同样会同时描边。截图见 `vision/tests/artifacts/highlight_q1_q2_xray_top.png` 和 `highlight_u1_u2.png`（均为测试注入数据，不是实际表笔测量）。

## 6. 测试

离线单元测试（无需 Key）：

```powershell
cd D:\hardware_agent
& 'D:\Program Files\Python312\python.exe' -m unittest discover -s vision/tests -t . -p "test_*.py"
& 'D:\hardware_agent\tools\node-v26.15.1-win-x64\node.exe' --test vision/tests/overlay.test.mjs
```

当前结果：**Python 37 tests OK；Node 6 tests pass**。覆盖 JSON/bbox/去重/重开、监控、问题、SSE、代理、模型参数、视频片段入口、3D 板卡上下文与表笔引脚校验、模型坐标核对与多候选消歧等。另用 Playwright 验证了 3D viewer 多器件同时描边、背面器件穿透高亮、sticky 高亮生命周期以及 viewer iframe 重载后恢复高亮（见 5.3）。

集成 UI E2E（mock upstream，无真实 API 费用；需要 8765/8770 未被占用）：

```powershell
& 'D:\Program Files\Python312\python.exe' -m vision.tests.e2e_workbench
```

最近一次：**PASS**，覆盖摄像头接入、展开 AI 分析、监控、告警详情、提问、历史固定、实时视频片段分析、停止释放会话。由于测试时使用 fake 上游，`live summary` 是模拟内容。

真实 API 测试（会消耗 Token）：

```powershell
# 先启动工作台（真实 .env）
& 'D:\Program Files\Python312\python.exe' -m vision.tests.e2e_minicpm
```

`e2e_minicpm` 用 Playwright + 确定性 Canvas 摄像头，实际录制 1.5s MP4 片段，调用 ModelBest MiniCPM-V，并检查 `/api/vision/sessions/.../live-video` 返回、`entry.kind == "video"`、模型名和“实时视频”标签页渲染。结果截图写入 `vision/tests/artifacts/workbench_minicpm_live_video.png`。

最近一次真实验证：**PASS**。1.5s 片段约 19KB，携带板卡上下文后结果端到端约 **2.6–4.8s**（模型/服务延迟波动）；测试期间录制 3 段、上传 1 段，返回 `MiniCPM-V-4.7-1B` 的结构化分析。截图测试时 DM40A 未连接，因此模型输出的表笔引脚被后端按约定清空；实时结果只包含电路板视觉结论。截图中也可看到“EDA · 已连接”和 3D PCB 面板。

## 7. 已知限制

- MiniCPM-V-4.7-1B 较小：实测会出现“summary 描述了疑似烧毁/异常，但 findings 为空”的情况，也会出现措辞不一致；当前保留“只报告有画面证据的发现”的约定，不会把 summary 文本强行转成 finding。告警仅作视觉层面的“疑似”，需要人工确认，不能当作电路故障结论。
- 实时视频是连续短视频片段分析，不是逐帧 WebRTC 实时流，也没有音频/双工语音能力；延迟约等于片段时长 + 模型请求时间。
- 表笔引脚识别还没有用真实“表笔接触电路板 + DM40A 有效读数”的场景做最终视觉验收。后端的测量门槛、板卡校验和 3D 补齐已有离线测试，但云端 1B 模型可能把网络名当焊盘号、漏字段或臆测探针；任何测量场景都需结合实际探针位置人工确认。
- 模型虽然被要求输出 `net`/`position3d`，但 1B 经常省略、JSON 失败或给出不一致的坐标；后端会以板卡精确值回退并标记 `positionSource="board"`，不会用错误坐标做高亮。若这些结果频繁回退，说明需要更大模型或更清晰画面，而不是后端坐标推算的问题。
- 板卡上下文使每次请求约增加 1.5 万 prompt tokens，实时视频请求的实际延迟因此明显变长（实测约 2.6–4.8s/片段，随服务波动）。
- 多片段同时到达时最新片段优先，旧片段会被丢弃；模型请求失败会提示并继续录制下一段。
- 3D/EDA 面板的嘉立创连接依赖 LCEDA Pro viewer 和本机嘉立创会话；若嘉立创 CLI 再次卡住，`dm40_server` 的启动脚本会记录 `viewer ...` 错误，可重启嘉立创后再试。
- ModelBest API Key 曾出现在聊天中；建议到 <https://platform.modelbest.cn> 控制台轮换后更新服务器 `.env`。不要把 `.env` 发到前端或提交到仓库。

## 8. 目录

```text
vision/
  __init__.py
  config.py            # ModelBest / MiniCPM 配置、限制、超时
  model_client.py      # ModelBest HTTP 网关（image_url / video_url）
  board_context.py     # 工程导出 → 3D 板卡结构；表笔引脚校验与 3D 补齐
  protocol.py          # JSON 提取、结构校验、bbox、匹配去重
  prompts.py           # 监控/问答/实时视频提示词
  monitor.py           # CameraSession / 后台监控 / 实时视频片段 / SSE
  server.py            # aiohttp 应用 + 视频 API + 代理
  static/
    vision-panel.js, vision-panel.css  # 工作台集成浮窗
    vision-camera.js   # 摄像头 / 屏幕捕获 / 下采样 / 录制流
    vision-live.js     # MediaRecorder 连续片段 + 上传
    vision-overlay.js, vision-geometry.mjs
  tests/
    test_*.py, board_context/model_client tests
    overlay.test.mjs
    e2e_workbench.py   # mock 上游集成 E2E
    e2e_minicpm.py     # 真实 ModelBest E2E
    e2e_common.py, fixtures/, artifacts/
dm40_server.py         # 原工作台后端 + 内嵌视觉后端 + 同源代理 + LCEDA viewer
demo.html              # 原工作台页面（02 号浮窗集成 Cloud Vision）
start_workbench.bat
start_vision.bat       # 已指向工作台（旧独立控制台已退役）
.env.example
requirements-vision.txt
```

`.env` 本机放置真实凭据，**不要提交**；`.gitignore` 已忽略 `.env`、`logs/`、`vision/tests/artifacts/`。
