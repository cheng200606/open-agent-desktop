# OpenAgent 内部 v0.1 交付说明

日期：2026-12-21  
版本定位：**内部自用 v0.1，不对外发布**；基线分支 `desktop/feature/task-workbench`，未打 Git tag（尚未获得提交/发布授权）。

## 启动方式

在项目根目录执行（PowerShell 7）：

```powershell
pwsh -NoProfile -File .\Start-M0.ps1
```

- 脚本注入 `.m0` 中固定版本的 Node 26.15.1、pnpm 12.6.0、Electron 45.8.2，使用隔离数据目录 `.m0/profile`。
- 开发服务器仅服务渲染，启动终端需保持运行；已有窗口时不要重复启动。
- 修改过 `desktop/packages/agent-runtime*` 源码时，先在已加载环境的 `desktop/` 下执行 `pnpm run build:agent-runtimes`。仅修改主/渲染进程时执行 `pnpm exec electron-vite build`。

## 本版包含

1. **真实 Hermes 文件任务闭环（P0）**
   - 配置向导：检测 Hermes、填写网关/API Key/模型、测试连接、保存、重新检测、一键安装入口、手动配置。
   - WSL + bwrap 隔离：7 项探针全部通过才开放真实目录；宿主提交门校验越界路径、符号链接/junction、输入与目标变化、旧批准重放。
   - 任务状态机、工具事件、审批绑定、拒绝不落盘、批准后写入并校验 `report.md`、输入哈希不变、历史回看、重启后旧批准失效并重新审批、关闭开关回到聊天并保留只读历史。
   - 本地 Qwen 与已获用户授权的 WorkBuddy 网关模型 `deepseek-v4.1-flash`（仅作 OpenAI 兼容模型调用，不是 WorkBuddy Agent）均完成真实 Electron + 真实 Hermes 实测；网关模型连续三轮及真实重启重批通过，证据见 `handoff/status/T15.md`。
2. **本地插件系统（P1，T16–T18 已完成）**
   - 默认关闭开发者模式；开启后支持从本地目录安装/卸载插件、启停、查看日志、一键全禁。
   - JS 工具插件独立 Worker 运行，崩溃不拖垮主进程；CLI 可执行插件通过 stdio JSON-RPC 接入；UI 插件使用沙箱 iframe + 受限 bridge；主题插件为独立装饰叠加层。
   - 管理页 `/app/openagent-plugins`，含侧边栏动态入口与 `?panel=<id>` 直达面板。
   - T17 每任务只读 MCP 桥：只有 `taskCallable: true` 且 `readOnly: true` 的已启用工具会进入 Hermes；每次调用重新核对实时允许列表，停用/卸载立即撤销。真实 JS 插件已经 Windows 宿主、WSL stdio shim、Hermes ACP 与 WorkBuddy 网关模型全链路调用验收；没有合格工具时不启动桥接。
   - 示例：`todo-stats`（JS 工具 + `task.completed` 工作流日志）、`cli-word-count`（CLI）、`notes-panel`（UI + bridge）、`aurora-theme`（主题）。
3. **主题样例（T21 部分）**
   - 另含 `liquid-glass-theme`、`soft-particles-theme`、`retro-grain-theme`、`scifi-cursor-theme` 四个主题包；主题层可开关，关闭或卸载后恢复默认，不修改业务 DOM/审批控件。
4. **会话内任务工作台与审阅区（T19/T20 初版）**
   - 从会话顶栏切换文件任务，聊天与任务视图通过 `Activity` 保留各自状态；任务按会话筛选历史。
   - 审批流提供执行时间线、来源哈希、统一 diff、批准/拒绝和已校验产物入口；宽容器使用右侧审阅区，窄容器回流到消息流。
   - 主窗口展示名为 OpenAgent；完整品牌资产、图标与视觉/性能走查仍属后续项。
   - 最终打磨修复重复 key、no-op 事件后轮询停止、Windows 暂存清理 EPERM 误报成功、乱序提示语义及窄栏长哈希溢出；真实纠正遵循 Hermes「先完整读取、再整文件覆盖」约束，独立 golden 校验不放宽。
5. **DSH 产品面清理（T22）**
   - 任务工作台只启用 Hermes，不要求也不默认配置 DSH；DSH 适配器代码保留为参考，不纳入首版验收。

## 本版不包含（已知缺口）

- T15/T17 核心验收已完成，A06 的真实停止与执行器强杀（WorkBuddy 网关模型测试配置）也已通过；仍未做长时插件并发压力、ACP 工具刷新、完整 GUI 内插件停用专项或 A07 提交中崩溃恢复矩阵，正常重启重批不代替提交原子性故障注入。
- A09 已通过真实 stdio + 桌面聊天工具链验收：配置可导入，工具由真实子进程执行并返回固定标记，支持断线恢复、越权拒绝和日志脱敏。它与 T17 的任务插件桥是两条独立链路；后者只暴露显式声明的只读任务工具，不把全部第三方插件能力暴露给 Hermes。
- T19/T20：会话内发起文件任务、聊天/任务视图状态保留、右侧审阅区和 OpenAgent 启动页标题已有初版实现；完整品牌资产、统一线性图标、设计 token/组件记录及多主题、窄窗、性能走查仍未完成。
- P2（T23 记忆中心与技能沉淀）与 P3（T25–T28）未开始。
- 全量 `pnpm lint` 已通过（0 errors / 0 warnings）；三组 typecheck、最终构建及聚焦主进程/共享/渲染回归均通过。未运行全量上游单测；既知 `acpPermissionPolicy.test.ts` 有 2 个 Windows 符号链接 EPERM 失败。
- A06 真实进程停止/强杀矩阵已通过（2 passed，55.13s）；A07 的提交中崩溃恢复仍有过程级 E2E 余项。本地 Qwen 真实重启重批已通过（1 passed，1.2m），WorkBuddy 网关模型真实重启重批也通过（1 passed，51.1s）。
- 一键安装 Hermes 的下载源/签名策略未定；Electron 默认图标仅为开发占位，不是品牌资产；对外发布前需完成 AGPL/品牌/第三方声明核查。

## 回归证据摘要

| 检查 | 结果 | 证据 |
|---|---|---|
| 主进程插件运行时 / 真实任务插件桥 | 10 passed / 2 passed | `handoff/status/T16.md`、`T17.md`、`T21.md` |
| 渲染层插件页 / 侧边栏 provider / 路由标题 | 3 files，73 passed | 本轮实跑（见 `T21.md` 命令） |
| `pnpm typecheck:node` / `typecheck:web` | exit 0 | 本轮实跑 |
| 真实 Electron 插件 E2E | 1 passed（17.2s） | `desktop/tests/e2e/smoke/plugins.test.ts`；`handoff/evidence/T18-plugins-page.png`、`T18-plugins-disabled.png` |
| 真实 Electron 任务闭环（本地 Qwen 网关） | 拒绝/批准/校验/历史/重启重批/开关关闭均通过 | `handoff/status/T14.md`、`handoff/ACCEPTANCE.md`、`handoff/evidence/T14-*.png` |
| 真实 Electron + WorkBuddy 网关模型连续三轮 | 1 passed（1.2m，严格证据模式）；拒绝、批准、已有报告再批准，三条历史与输入不变 | `handoff/status/T15.md`、`handoff/evidence/T15-workbuddy-*.png` |
| WorkBuddy 网关模型真实重启重批 | 1 passed（51.1s）；新审批 ID、旧批准失效、重新批准后黄金报告 | `handoff/evidence/T15-workbuddy-restart-*.png` |
| A06 真实停止 / 强杀 | 2 passed（55.13s）；三种停止 21ms / 529ms / 21ms，强杀 3 个受控进程后 `process_exited`，均无残留或意外提交 | `taskWorkbench.process.manual.test.ts`、`handoff/evidence/T15-A06-process.json` |
| T17 真实 WSL/Hermes + JS 插件 + WorkBuddy 网关模型 | 4 passed（39.60s）；另真实 WSL 隔离回归 5 passed | `handoff/status/T17.md`、`wslHermesTransport.manual.test.ts` |
| 最终构建静态检查 | 全量 lint 0 errors / 0 warnings；node/web/e2e typecheck 均 exit 0 | 本轮实跑；`change:scope` 与 `docs:affected` 已按上游基线执行 |
| 最终构建聚焦回归 | 主进程 118 passed / 8 skipped；共享 9 passed；渲染 6 files / 93 passed | 跳过为条件启用的真实 WSL 手动项；未宣称全量上游测试 |
| 最终构建与 Electron 回放 | `electron-vite build` 成功；1 passed（18.0s） | `.m0/openagent-verification-build.log`、`handoff/evidence/T10-*.png` |
| 最终构建真实 Hermes 双轮 | 1 passed（2.1m）；真实纠正后批准，黄金报告/输入不变/历史/零页面错误通过 | `handoff/status/T14b.md`、`handoff/evidence/T14-real-approval.png`、`T14-real-succeeded.png` |
| 最终构建真实重启重批 | 1 passed（1.2m）；新审批 ID、旧批准失效提示、批准后黄金报告与零页面错误通过 | `handoff/evidence/T14-restart-reapproval.png`、`T14-restart-succeeded.png` |

## 安全与边界

- 第三方插件允许本地任意代码，风险由用户承担；默认关闭开发者模式，不加载第三方插件。
- 任务工具的 `readOnly` 是开发者契约，不是插件安全沙箱；默认示例没有任务开放标记。桥接不放宽文件隔离、写入审批与独立校验，WSL Hermes 需具备其锁定的 `mcp==2.3.0`，缺失时明确报错而不是静默跳过。
- 真实目录仅在 Hermes 检测、WSL 就绪、隔离探针全部通过时开放；未验证隔离前仅限合成测试目录。
- 密钥不写入日志；`.m0/`、`.m1/`、`references/` 不提交、不发布。
- 底座为 AGPL-3.0 的 Cherry Studio，对外发行前必须重新评估许可证与品牌合规。