# 完整工作台 成果仓库

仅收录已开发完成、通过验收且可独立交付的成果。开发、试验和待验收任务留在正式仓库外。验收通过后按功能导入最终文件和必要依赖，在干净环境中复测，并在提交说明中记录验收范围与结果。仅维护 main，不导入开发分支、临时文件或在研提交历史。三个仓库各自独立交付。

## 克隆后启动步骤

需要：**Node.js 24+**、**Python 3.10+**。

### 1. 安装依赖

```powershell
# 前端 3D 查看器依赖
cd viewer-prototype
npm ci
cd ..

# DM40A 万用表与 Cloud Vision 视觉分析依赖
pip install -r assistant/requirements.txt -r hardware_agent/requirements-vision.txt
```

### 2. 配置视觉分析环境变量（可选，用于 AI 视觉监控 / 实时视频 / 提问分析）

```powershell
Copy-Item hardware_agent\.env.example hardware_agent\.env
# 编辑 hardware_agent\.env，填入 ModelBest / MiniCPM API Key
```

### 3. 一键启动

双击仓库根目录的 **`启动工作台.cmd`**（或运行 `./workbench-3d/start-live.ps1`），会自动拉起三个本机服务：

- 主工作台：`http://127.0.0.1:3488/live/`
- DM40A 数据流：`http://127.0.0.1:8766/stream`
- 视觉分析后端：`http://127.0.0.1:8770/api/vision/health`

## 运行单元测试

```powershell
node --test workbench/memory.test.mjs workbench-3d/tests/integration.test.mjs workbench-3d/tests/pin-targets.test.mjs
```
