# Open Agent Desktop

**后续开发请先读 [Agent 交接入口](handoff/START.md)**，包含产品方案、任务依赖、代码归属和验收用例。当前长期战略见 [docs/ROADMAP-v2.md](docs/ROADMAP-v2.md)（Self-improving Autonomous Agent System，OA-001…OA-015），V1.0 工程路线见 [docs/ROADMAP.md](docs/ROADMAP.md)，Phase 0 现场审计见 [docs/phase0/01-project-audit.md](docs/phase0/01-project-audit.md)。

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

[实测报告](m1/REPORT.md) · [复测说明](m1/README.md) · [逐轮结果](m1/results.json)。M2 首选执行器为 **Hermes**，测试模型使用 **WorkBuddy 网关中的 `deepseek-v4.1-flash`**（仅作 OpenAI 兼容模型测试，不是 WorkBuddy Agent）；保留 DSH 适配器作为代码参考。M1 的 ACP 层结论已在后续正式桌面、审批与隔离工作区中继续验收，当前状态见下文与 `handoff/ACCEPTANCE.md`。

## M2 实测与当前状态（2026-12-21）

**结论：真实 Hermes 文件任务、写入审批、独立校验、历史回看、重启重批、本地插件管理及显式只读任务插件桥已形成更新的内部 v0.1；本地 Qwen 与已获授权的 WorkBuddy 网关模型（`deepseek-v4.1-flash`，仅作测试模型）均有真实验收。尚未正式发布，也不宣称全部规划完成。**

- **配置与隔离**：Hermes 检测、连接测试、保存/重新检测和安装入口已落地；真实目录只在 WSL + bwrap 边界探针全部通过后开放。孤儿进程树与陈旧目录清理有真实测试。见 `handoff/status/T12.md`、`T13.md`。
- **真实文件闭环**：本地 Qwen 的拒绝、批准、校验、历史、重启重批与开关只读通过；WorkBuddy 网关 `deepseek-v4.1-flash` 的真实 Electron 连续三轮（拒绝、批准、已有报告再批准）及真实重启重批通过。报告与黄金内容一致、输入不变，证据见 `handoff/status/T14.md`、`T15.md` 和 `handoff/evidence/T15-workbuddy-*.png`。
- **本地插件系统**：支持 JS Worker / CLI JSON-RPC、沙箱 UI iframe、主题叠加层、动态侧边栏和 `task.completed` 工作流；开发者模式默认关闭。T17 新增每任务只读 MCP 桥，只有 `taskCallable + readOnly` 的已启用工具才会暴露，调用时实时核对撤销状态；真实 JS 插件已经 WSL/Hermes + WorkBuddy 网关模型实际发现并调用。见 `handoff/status/T16.md`–`T18.md`。
- **界面与主题**：会话内文件任务入口、执行时间线、来源哈希、统一 diff、右侧审阅区、窄容器回流、历史搜索及 OpenAgent 展示名已实现；另有 5 个可选主题样例。DSH 不进入当前任务产品路径，仅保留代码参考。见 `handoff/status/T19.md`–`T22.md`。
- **本轮真实验证**：A06 真实停止/强杀矩阵 2 passed（55.13s），三种停止均无残留或意外提交，强杀后分类为 `process_exited`；T17 主进程聚焦回归 40 passed，真实 WSL 隔离 5 passed，真实 Hermes/JS 插件/WorkBuddy 网关模型 4 passed（39.60s）；WorkBuddy 网关模型真实 GUI 三轮 1 passed（1.2m，严格证据模式），真实重启 1 passed（51.1s）。全量 `pnpm lint` 0 errors / 0 warnings，三组 typecheck、`electron-vite build` 与 `docs:check` 均通过；完整命令与未测范围见 `handoff/ACCEPTANCE.md`。
- **v0.1 后续增量**：[九阶段进度与证据](handoff/PROGRESS-v0.2.md)记录真实崩溃恢复、插件停用、主题采样、加密项目记忆、可选报告模板和中断输入核对。Windows 仍只用于隔离测试目录。桌面源码副本在不含参考仓库时已通过离线安装、构建与回放，[严格独立运行检查](handoff/INDEPENDENCE.md)仍未通过。
- **仍待办**：通用记忆与 Skills、长任务续跑、并行协作、计算机操作、长时间运行与正式安装包验证。未运行全量上游单测，Windows 符号链接 EPERM 两项为既有边界。

