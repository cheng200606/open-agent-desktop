# Open Agent Desktop

**后续开发请先读 [Agent 交接入口](handoff/START.md)**，包含产品方案、任务依赖、代码归属和验收用例。

Windows 优先的个人桌面 Agent。用户选定工作目录、提出任务，能看到执行进度、审批写入、随时停止，最终打开经过校验的成果。以 ChatGPT 桌面端的可见交互为体验参考，使用公开协议和可配置的模型服务。

## 技术选择

以 Cherry Studio 为唯一桌面代码基线，复用 Electron、TypeScript、模型配置、会话和工具界面。优先用 Hermes 验证长任务与上下文管理，用 DeepSeek Harness 验证运行时可替换性，并参考其插件生命周期。两者通过 Agent Client Protocol（ACP）分别运行，每个任务只用一个执行器。DeepSeek Harness 自述仍为开发预览，首版不依赖其内部插件 API。

三个仓库均为默认分支单提交浅克隆。下表固定首次验收版本，后续升级应重新跑同一组任务。

| 本地参考 | 上游和分支 | 提交 | LICENSE |
|---|---|---|---|
| [Cherry Studio](references/cherry-studio) | [CherryHQ](https://github.com/CherryHQ/cherry-studio) main | cf5e95e778ad85e64a24fc514be0e234f12cf267 | AGPL-3.0 |
| [Hermes Agent](references/hermes-agent) | [NousResearch](https://github.com/NousResearch/hermes-agent) main | 89d051cef4283d8006fb52186e751282c05f9d42 | MIT |
| [DeepSeek Harness](references/deepseek-harness) | [deepseek-ai](https://github.com/deepseek-ai/deepseek-harness) master | 9e7a0955611d0ce6ad198b8b750cbb90ee1d120b | MIT |

references 仅供对照。已在同级 desktop 目录建立独立 Git 工作副本，保留上游记录，产品文档和测试随产品分支提交。按开源衍生版规划，发布前检查许可证、第三方声明、品牌与源码交付要求。若要闭源发行，应在投入界面改造前重新评估授权和底座。

## 第一版验收任务

在临时工作区放入 a.md（两项待办，一项已完成）和 b.md（一项待办），要求“汇总未完成事项，按来源生成 report.md”。用户应能看到文件读取、拟写入路径和预览，批准后直接打开报告。自动检查三条待办各出现一次、来源正确、无已完成项、输入文件哈希不变。拒绝写入时目录内容不变。故意删去报告一行时校验必须失败。

## 实施顺序

| 阶段 | 工作与交付 | 通过条件 |
|---|---|---|
| M0 基线 | 创建 desktop，隔离 Node 和应用数据，启动未修改的 Cherry。记录 CLI 版本、启动日志和配置步骤 | Windows 新配置可启动、创建会话、完成一次流式对话，原有用户数据不变 |
| M1 执行验证 | 先跑 Hermes，再跑 dsh。用相同测试文件分别记录 ACP 握手、工具事件、权限、取消与退出。补充可重放的脱敏事件样本 | 两者各跑三次并记录结果。只有能限制写入、处理拒绝和停止的执行器可默认启用。若均不达标，先用只读输入和宿主代写完成验证 |
| M2 首版 | 在现有会话中增加任务状态、审批、产物链接和校验结果。接入一个只读 MCP 测试工具 | 默认执行器连续三次通过汇总任务，拒绝、取消、进程退出、超时、校验失败均不误报成功。重启能查看历史和产物 |
| M3 可靠性 | 增加上下文摘要、项目级可编辑记忆、断点记录和第二模型配置 | 压缩后保留目标和约束，跨项目检索无串用，删除后无法再召回。中断恢复不重复写文件 |
| M4 扩展 | 先用受控浏览器验证本地表单，再试 Windows UI Automation。最后增加只读子任务并行和主任务验收 | 用户可接管，停止后无后续操作。外发单独审批，子任务失败可定位且不会覆盖主任务成果 |

## 开发起点

首次检查时 node -v 为 v24.16.0。[基线清单](references/cherry-studio/package.json)要求 Node >=26.15.1 且 <27，pnpm 12.6.0。以下为首次初始化记录，现有工作区不需要重复克隆。首次启动会下载二进制依赖。

~~~powershell
git clone --no-local -c core.longpaths=true ./references/cherry-studio desktop
Set-Location desktop
git remote set-url origin https://github.com/CherryHQ/cherry-studio.git
git remote rename origin upstream
git switch -c feature/task-workbench cf5e95e778ad85e64a24fc514be0e234f12cf267
pnpm install --frozen-lockfile
pnpm dev
~~~

先追踪 [运行时注册](references/cherry-studio/src/main/ai/runtime/registry.ts)、[Hermes 适配器](references/cherry-studio/packages/agent-runtime-hermes-acp/src/adapter.ts) 和 [dsh 适配器](references/cherry-studio/packages/agent-runtime-deepseek-harness-acp/src/adapter.ts)。核对现有事件与持久化字段，只补缺失部分。长任务参考 [Hermes 上下文压缩](references/hermes-agent/agent/context_compressor.py)，插件启停参考 [dsh 插件管理](references/deepseek-harness/packages/boot/plugin-manager/README.md)。

### 执行与验收边界

- 渲染进程负责展示和收集决定。主进程维护任务 ID、会话 ID、工作区、执行器、事件序号与产物记录。密钥使用现有凭据管理，日志只留脱敏摘要。
- 执行中可进入等待审批或校验。成功必须有校验记录。失败、取消、中断分开显示。重启后先核对磁盘与最后一条事件，再让用户选择继续。只读请求最多自动重试两次，写入结果未知时先查证。
- ACP 可传递事件，不能单独限制外部进程权限。先在隔离测试环境验证越界路径、符号链接和直接写入。无法约束的执行器不得接触真实工作区。宿主代写时绑定目标路径与内容摘要，变更后重新审批。
- 第一版只交付上述文件任务和历史回看。全桌面控制、多 Agent、插件市场及个人知识库同步均不作为首版依赖。后续可通过显式授权接口与 Personal AI Life OS 交换选定记录。

## M0 实测记录

在项目根目录执行以下命令启动已有开发副本。已有窗口时请勿重复启动。

~~~powershell
pwsh -NoProfile -File .\Start-M0.ps1
~~~

- desktop 位于 feature/task-workbench，基线与参考提交一致。env-m0.ps1 在当前进程设置 Node 26.15.1、pnpm 12.6.0、独立依赖存储和 CS_DEV_PROFILE_ROOT。系统 Python、Visual Studio 和 node-gyp 默认缓存仍由本机提供。
- pnpm install --frozen-lockfile 成功。启动脚本复用安装阶段构建的运行时，以已校验的 Electron 45.8.2 和通过内存查询的 SQLite 预编译模块启动，省去重复下载及强制重编译。若修改运行时源码，启动前在已加载环境的 desktop 目录执行 pnpm run build:agent-runtimes。
- [启动日志](.m0/start.log)确认独立数据目录 .m0/profile。Electron 主窗口响应正常。开发服务器仅用于渲染，必须保持启动终端运行。
- [聊天测试](.m0/smoke.log)通过。复制上游 chatOutputLimitFinishReason 测试与 fixture，仅调整导入和渲染地址至本机 Vite 服务。临时副本测试后移至 .m0。独立测试配置下本地模拟服务验证了[正常回复](.m0/evidence/output-limit-stop-control.png)和[截断提示](.m0/evidence/output-limit-chat.png)。未验证外部模型账户、真实推理和 M1 执行器。
- .m0 包含运行文件、缓存和个人开发数据，不要发布或提交。


## M1 实测与选型

[实测报告](m1/REPORT.md) · [复测说明](m1/README.md) · [逐轮结果](m1/results.json)。M2 首选 Hermes + WorkBuddy，保留 DSH 适配器。已在 Cherry ACP 层验证，正式桌面审批与真实工作区权限仍待验收。

## M2 实测与当前状态（2026-12-20）

**结论：M2a 离线演示可放行；M2b / 真实目录不放行，M2 全部验收条件尚未满足。**

- 已落地 T01–T10 模块与正式桌面集成：共享任务契约、ACP 桥接与故障分类、工作区隔离/暂存、事件存储、报告校验器、任务编排器、提交门、只读 MCP 适配器、`task-workbench` 渲染组件，以及主进程 IPC 路由、`TaskWorkbenchPage` 和 `/app/task-workbench` 入口（侧边栏/启动台）。
- **真实 Electron 界面验证（回放模式）**：`CS_TASK_WORKBENCH_REPLAY=1` 下打开任务工作台 → 扫描临时目录 `a.md`/`b.md` → 第一轮拒绝写入（状态 `rejected`、目录无输出）→ 第二轮批准写入（状态 `succeeded`、`report.md` 内容等于黄金三行、输入不变）→ 历史可回看。证据见 `handoff/status/T10.md`、`handoff/status/T11.md` 与 `handoff/evidence/`。
- 回归结果：主进程 93 项、共享契约 9 项、渲染相关 116 项单元测试全部通过；`pnpm typecheck:node`、`pnpm typecheck:web`、`electron-vite build` 均 exit 0；Electron Playwright 冒烟 1 passed。
- **未验证/受阻**：真实 Hermes/DSH 文件系统隔离未证明，真实目录任务默认关闭；主进程未接入真实 ACP 传输，未跑真实 WorkBuddy 网关连续三轮；只读 MCP 未注册为真实 stdio server；A06/A07/A08 主要为单元故障注入覆盖。逐项状态与缺口见 [验收表](handoff/ACCEPTANCE.md)。
- 回放模式明确标注「合成回放模式：使用进程内确定性替身，不调用真实网关」，不得当作真实运行时或真实隔离证据。

