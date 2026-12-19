# workbench-3d 本机合并进度

合并版入口为 [工作台](http://127.0.0.1:3488/live/)，启动方法和依赖见 [README](README.md)。首次测试使用缓存 OBJ，重启后嘉立创成功导出新 OBJ，加载 69 个器件。已实测 PCB 选中 J1 后，3D 高亮和器件详情同步更新。运行 `node workbench-3d/tests/verify-browser.mjs --connected --reselect` 确认当前页同位号定位回执。跨器件定位与原理图跳转仅通过模拟验证，真机仪表和 CAM 仍待实测。

## 第四轮历史记录（合并前）

- **任务书**：`team-kit/ANTIGRAVITY-WORKBENCH-INTEGRATION.md`
- **工作边界**：仅在 `workbench-3d/` 新增文件，未改动仓库其他目录，未占用 `3456 / 3468 / 18456 / 18457`，未连接真机与真实嘉立创桥。
- **最后更新时间**：2026-12-18 15:36 (+08:00)

## 里程碑进度

| 阶段 | 状态 | 说明 | 验证时间 |
| --- | --- | --- | --- |
| 1. 核对现有合同（主工作台 / 3D 查看器 / EDA 桥） | 已完成 | 已核对 `Hackflows-workbench`、`viewer-prototype/public`、`hackflows-eda-extension` 现状 | 2026-12-18 15:23 |
| 2. 实现核心浏览器 ES 接入模块与纯状态/桥接适配 | 已完成 | `index.js`、`mount-model.js`、`sync-engine.js`、`eda-adapter.js` | 2026-12-18 15:27 |
| 3. 实现本机独立联调示例服务与页面 | 已完成 | `express-attach-example.cjs`、`demo/server.mjs`（默认端口 `3488`）与 `demo/` 页面 | 2026-12-18 15:31 |
| 4. 自动化单测 (`node --test`) | 已完成 | `node --test workbench-3d/tests/integration.test.mjs` **5/5 通过（0 失败）** | 2026-12-18 15:34 |
| 5. 浏览器 E2E 联调与双分辨率截图 | 已完成 | `node workbench-3d/tests/verify-browser.mjs`（端口 `3491`）：`ok: true`，0 错误，留存 `1366×768`（4 张）与 `1920×1080`（2 张）真实截图 | 2026-12-18 15:29 |
| 6. 面向主工作台开发者的交接文档 (`README.md`) | 已完成 | 已写入依赖清单、同源路由、最小粘贴挂载代码、事件与扩展合同、失败降级、真实桥启用步骤、截图索引与未验证边界 | 2026-12-18 15:36 |

## 已完成项
- 可移植浏览器 ES 挂载包：`workbench-3d/index.js`、`mount-model.js`、`sync-engine.js`、`eda-adapter.js`、`express-attach-example.cjs`。
- 独立零拷贝本机联调示例：`workbench-3d/demo/server.mjs` + `index.html` / `demo.js` / `demo.css`。
- 单元测试与浏览器端到端验证：`workbench-3d/tests/integration.test.mjs`（5/5 通过）、`workbench-3d/tests/verify-browser.mjs`（`ok: true`，0 控制台/页面/网络错误）。
- 完整交接文档与视觉证据：`workbench-3d/README.md`、`review/e2e-report.json` 及 `review/screenshots/` 6 张完整视口截图。

## 当前步骤
- 全部第四轮交付物已完成并验收通过。

## 当前阻塞
- 无（Chrome 无头进程受 Windows 沙箱 Crashpad 管道限制，浏览器 E2E 已按允许的非沙箱本地回环模式完整跑通并留存报告与截图；未连真机与真实 EDA 桥详见 README 第七节）。

## 集成复核
- 修复仓库根目录测点表读取、Express BOM 与坐标解析、查看器子路径加载。已复测独立示例和 Express 挂载两种方式，TP4 设计条件、单步同步与模拟 EDA 回执均通过。
- 生产主页面与真实嘉立创扩展尚未联调。
