# Hackflows 硬件调试工作台（正式成果库）

> 仅收录已开发完成、通过验证且可独立交付的成果。日常开发留在正式仓库外；验收通过后按功能导入最终文件和必要依赖，并在提交说明中记录验收范围与结果。仅维护 `main` 分支。

## 核心能力

- **3D PCB 与双表笔指引**：加载嘉立创导出的 3D 板卡模型、网表、BOM 与 PNP，支持元件/引脚高亮（自动排除表笔描边）、平滑相机过渡、表笔从当前位置连续移动（无瞬移），以及跟随红/黑表笔与操作步骤的 **3D 空间悬浮标签**。
- **Agent 多假设故障排查**：支持 DeepSeek Harness（默认只读模式）与 Codex。描述故障现象（如「USB 接收不到信号」「LED 灯不亮」）时，按上游 → 下游列出可点击的排查卡片，点击后自动收起底部面板，边移动表笔边在 3D 模型上方显示对应理由；支持直接用语音/文字触发 **`save` 写入实测数据库**，排查时自动结合当前板卡跨会话最近 20 条 `live` 实测记录（`measurements`）。
- **DM40A 蓝牙万用表融合**：纯实时读数（无模拟数据），完整展示 10 档位状态矩阵与分类配色；支持任意引脚/表笔组合直接记录实测、备注、本地持久化、点击回定位与 CSV 导出。
- **松果 CAM 直连 + AI 视觉分析**：右下角悬浮窗支持直接输入设备 IP/URL（如 `10.136.25.21`、`10.174.103.1`）建立 WebRTC 连接，首帧到达后自动桥接视频流至 AI 分析管道，无需额外点击「本机」或「复用页」；内置 `MiniCPM-V-4.7-1B` 视觉分析（**监控**单帧异常检测、**实时视频**连续片段分析、**提问分析**单帧问答），并包含 JSON 语法容错修复。

## 快速开始（克隆后一键启动）

环境要求：**Node.js 24+**、**Python 3.10+**、Windows PowerShell。

### 1. 克隆并安装依赖

```powershell
git clone https://github.com/ZZC43013/hackflows-workbench.git
cd hackflows-workbench

# 安装 3D 查看器前端依赖
cd viewer-prototype
npm ci
cd ..

# 安装 DM40A 与 Cloud Vision 视觉分析 Python 依赖
pip install -r assistant/requirements.txt -r hardware_agent/requirements-vision.txt
```

### 2. 配置视觉分析密钥（可选）

启用 Cloud Vision（`监控` / `实时视频` / `提问分析`）前，复制示例配置并填入 `ModelBest` / `MiniCPM` API Key：

```powershell
Copy-Item hardware_agent\.env.example hardware_agent\.env
# 编辑 hardware_agent\.env（该文件已被 .gitignore 忽略，不会提交到 git）
```

### 3. 一键启动工作台

双击根目录 **`启动工作台.cmd`**，或在 PowerShell 运行：

```powershell
.\workbench-3d\start-live.ps1
```

启动脚本会自动拉起并校验三个本机服务：

| 服务 | 默认地址 | 说明 |
| :--- | :--- | :--- |
| 主工作台 | `http://127.0.0.1:3488/live/` | 3D 查看器、控制台、Agent 与松果 CAM 浮窗 |
| DM40A 数据流 | `http://127.0.0.1:8766/stream` | 蓝牙万用表只读实时流（单连接锁，请避免多标签页同时占用） |
| 视觉分析后端 | `http://127.0.0.1:8770/api/vision/health` | Cloud Vision / MiniCPM-V 推理服务 |

> **嘉立创实时同步**：默认同步端口为 `18456`。如未连接嘉立创工程，也可使用内置 `hackflows` 导出包进行离线查看与排查演示。

## DM40A 档位协议对照

基于 `assistant/DM40A_使用与二次开发手册.md` 与 `dm40a_refs/dm40ble/dm40ble.py`：

| `mode_byte` | 档位 | 返回单位 | 状态 |
| :--- | :--- | :--- | :--- |
| `0x30` | 直流电压 (`DC Voltage`) | `mV`（前端同步显示 `≈ V`） | 已确认 |
| `0x70` | 交流电压 (`AC Voltage`) | `mV`（前端同步显示 `≈ V`） | 已确认 |
| `0x39` | 直流电流 (`DC Current`) | `mA` | 已确认 |
| `0x79` | 交流电流 (`AC Current`) | `mA` | 已确认 |
| `0x04` | 二极管 (`Diode`) | `V` | 已确认 |
| `0x44` | 通断 (`Continuity`) | `Ω` | 已确认 |
| `0x03` | 电容 (`Capacitance`) | `nF` | 已确认 |
| `0x05` | 频率 (`Frequency`) | `Hz` | 已确认 |
| `0x45` | 温度 (`Temperature`) | `°C` | 已确认 |
| `0x32` | 电阻 (`Resistance`) | `Ω` | 待真机核对 |

蓝牙连接提示：在 DM40A 机身上进入 **设置 → 其他设置** 开启蓝牙后**退回测量主界面**，并确保未被手机 App 或其他工作台标签页占用。

## 目录结构

```text
hackflows-workbench/
├── 启动工作台.cmd              # Windows 一键启动入口
├── workbench/                  # Agent 调度、语音/文字底栏、SQLite 证据库
├── workbench-3d/               # 合并服务 (3488)、实时联动、E2E 与单元测试
├── viewer-prototype/           # 3D 查看器、控制台 UI、松果 CAM 播放器与板卡导出包
├── probe-tutorial/public/      # 3D 双表笔模型与平滑动画控制器
├── hackflows-eda-extension/    # 嘉立创 EDA 同步桥与扩展脚本
├── assistant/                  # DM40A SSE 流服务与 Python 封装
├── dm40a_refs/dm40ble/         # DM40A BLE 底层驱动
├── hardware_agent/vision/      # Cloud Vision 视觉分析前后端与容错解析
├── team-kit/                   # 公共参考板配置与测试样例
└── 项目资料/调试验收/测点.csv   # 参考板测点预期表
```

## 验证与测试

```powershell
# 核心单元测试（集成同步 / 引脚定位 / SQLite 证据库）
node --test workbench/memory.test.mjs workbench-3d/tests/integration.test.mjs workbench-3d/tests/pin-targets.test.mjs

# 浏览器端到端验证（可选）
node workbench-3d/tests/verify-browser.mjs --live --pins
```

## 仓库排除项

`.gitignore` 已自动排除 `.env` 密钥、运行日志（`logs/`、`*.log`）、本地数据库（`*.sqlite*`）、依赖目录（`node_modules/`）、缓存与验收截图（`.cache/`、`review/`）、同步冲突文件及超大导出文件（`pcb_1_PCB1_ibom.html`、`pcb_1_PCB1_3d.step`）。
