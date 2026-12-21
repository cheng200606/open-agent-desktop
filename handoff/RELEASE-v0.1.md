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
   - 本地 OpenAI 兼容网关下已完成真实 Electron + 真实 Hermes 实测；WorkBuddy 外部网关连续三轮（T15）待用户明确授权，不宣称已通过。
2. **本地插件系统（P1，T16–T18 已完成）**
   - 默认关闭开发者模式；开启后支持从本地目录安装/卸载插件、启停、查看日志、一键全禁。
   - JS 工具插件独立 Worker 运行，崩溃不拖垮主进程；CLI 可执行插件通过 stdio JSON-RPC 接入；UI 插件使用沙箱 iframe + 受限 bridge；主题插件为独立装饰叠加层。
   - 管理页 `/app/openagent-plugins`，含侧边栏动态入口与 `?panel=<id>` 直达面板。
   - 示例：`todo-stats`（JS 工具 + `task.completed` 工作流日志）、`cli-word-count`（CLI）、`notes-panel`（UI + bridge）、`aurora-theme`（主题）。
3. **主题样例（T21 部分）**
   - 另含 `liquid-glass-theme`、`soft-particles-theme`、`retro-grain-theme`、`scifi-cursor-theme` 四个主题包；主题层可开关，关闭或卸载后恢复默认，不修改业务 DOM/审批控件。
4. **DSH 产品面清理（T22）**
   - 任务工作台只启用 Hermes，不要求也不默认配置 DSH；DSH 适配器代码保留为参考，不纳入首版验收。

## 本版不包含（已知缺口）

- T15 WorkBuddy 外部网关连续三轮：待授权运行。
- T17 剩余项：插件工具尚未注册进 Hermes 会话内工具/技能调用链；当前工具可在插件页运行，工作流触发支持 `task.completed`。
- A09 只读 MCP 真实 stdio 服务未注册到桌面设置。
- T19/T20：ChatGPT 风格主界面改造、独立右侧 diff/产物面板、对话内发起任务、OpenAgent 展示名/启动页/统一线性图标/完整设计 token 文档，延后到 v0.2。
- P2（T23 记忆中心与技能沉淀）与 P3（T25–T28）未开始。
- 未运行全量 lint 与全量单测；既知 `acpPermissionPolicy.test.ts` 有 2 个 Windows 符号链接 EPERM 失败。
- 一键安装 Hermes 的下载源/签名策略未定；Electron 默认图标仅为开发占位，不是品牌资产；对外发布前需完成 AGPL/品牌/第三方声明核查。

## 回归证据摘要

| 检查 | 结果 | 证据 |
|---|---|---|
| 主进程插件单测（含 8 个示例） | 8 passed | `handoff/status/T16.md`、`T21.md` |
| 渲染层插件页 / 侧边栏 provider / 路由标题 | 3 files，73 passed | 本轮实跑（见 `T21.md` 命令） |
| `pnpm typecheck:node` / `typecheck:web` | exit 0 | 本轮实跑 |
| 真实 Electron 插件 E2E | 1 passed（17.2s） | `desktop/tests/e2e/smoke/plugins.test.ts`；`handoff/evidence/T18-plugins-page.png`、`T18-plugins-disabled.png` |
| 真实 Electron 任务闭环（本地 Qwen 网关） | 拒绝/批准/校验/历史/重启重批/开关关闭均通过 | `handoff/status/T14.md`、`handoff/ACCEPTANCE.md`、`handoff/evidence/T14-*.png` |

## 安全与边界

- 第三方插件允许本地任意代码，风险由用户承担；默认关闭开发者模式，不加载第三方插件。
- 真实目录仅在 Hermes 检测、WSL 就绪、隔离探针全部通过时开放；未验证隔离前仅限合成测试目录。
- 密钥不写入日志；`.m0/`、`.m1/`、`references/` 不提交、不发布。
- 底座为 AGPL-3.0 的 Cherry Studio，对外发行前必须重新评估许可证与品牌合规。