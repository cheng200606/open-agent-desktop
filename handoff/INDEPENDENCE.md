# OpenAgent 独立化审计 · Phase 0 / 7

2026-12-21，Windows，桌面分支 `feature/task-workbench`，HEAD `821e9ccb23`，检查包含本地未提交工作。**工作台仍需单独部署 Hermes。** 在启动脚本、样例插件及桌面构建和产品源码中，静态扫描未命中三个参考克隆的路径。尚未在干净机器上移除克隆后重装、构建或执行任务。

## 复测与证据

在项目根目录使用 PowerShell 7 和 Git。脚本只输出命中文件名，不连接网关或打开应用。

~~~powershell
pwsh -NoProfile -File ./scripts/Test-Independence.ps1
pwsh -NoProfile -File ./scripts/Test-Independence.ps1 -RequireStandalone
~~~

| 检查 | 本次结果 | 判断 |
| --- | --- | --- |
| 默认 | 退出 0，referencePathHits 为空 | 未发现直接引用，若命中则退出 1 |
| 严格 | 退出 2，hermesRuntimeHits 包含 wslHermesSandbox.ts、wslHermesTransport.ts | 仍存在外置 Hermes 路径和 ACP 入口，独立运行验收未过 |
| 正对照 | 用脚本的路径表达式扫描 scripts/diagnose-env.ps1，命中 3 行 | 该诊断单独核对参考版本，缺失只告警，未纳入产品入口 |

扫描使用工作树文件，包括未跟踪但未忽略的文件。路径检查覆盖 `Start-M0.ps1`、`env-m0.ps1`、`plugins/`、`desktop/`，跳过桌面 Markdown、二进制和 Git 忽略项。严格模式额外寻找工作台 TypeScript 中现有 Hermes 安装及导入标记。动态路径、链接实际指向、依赖下载内容、改名的执行器和外部配置仍需运行验证。注释也可能命中。脚本报错时须按输出排查，不能据退出 1 单独推断依赖存在。

## 复用和边界

| 来源 | 现场证据 | 处理 |
| --- | --- | --- |
| Cherry Studio | `git -C desktop merge-base --is-ancestor cf5e95e7 HEAD` 退出 0。根索引的 desktop/package.json 为普通文件。desktop/LICENSE 为 AGPL v3 | 保留 Electron、通用 ACP、配置与会话。移除对照克隆不会消除衍生源码的许可条件 |
| Hermes | `desktop/src/main/ai/taskWorkbench/taskWorkbenchRuntime.ts` 在真实路径创建 WslHermesTaskTransport，回放另用 ReplayTaskTransport。wslHermesTransport.ts 使用本地 agent-runtime-hermes-acp 包和 bwrap 内的 python3 -m acp_adapter.entry | wslHermesSandbox.ts 要求 WSL 内 /opt/openagent/hermes-src、hermes-site、Python、bwrap，使用插件时还检查 MCP SDK。参考克隆的 LICENSE 为 MIT，未核对实际部署副本版本 |
| DeepSeek Harness | 通用 `desktop/src/main/ai/runtime/acp/acpPresets.ts` 与 AcpConnection.ts 仍导入本地适配器，工作台沿用 T22 的 Hermes 单路径。参考克隆 LICENSE 为 MIT | 无需为文件任务启动 DSH。直接删除适配器会破坏通用入口，先核对所有消费者 |

根索引的三个 gitlink 与本机各自 HEAD 一致，现场 HEAD 依次为 Cherry `3fdcd6dc`、Hermes `e2b8af9c` 和 DSH `9e7a0955`。前两者已偏离 README 首验值（Cherry `cf5e95e7`、Hermes `89d051ce`），旧文记录的 `ccf4f888`/`7911d196` 也已变化；保留历史基线，复测时记录实际执行器版本。发布前另查品牌、许可证文本、第三方声明、对应源码与交付方式。2026-12-21 Phase 0 现场审计的完整证据见 [docs/phase0/](../docs/phase0/01-project-audit.md) 与 [docs/ROADMAP.md](../docs/ROADMAP.md)；本轮在 Git Bash 用等价正则复现：默认扫描无 reference 路径命中，严格扫描仍命中 `wslHermesSandbox.ts`、`wslHermesTransport.ts`，独立运行结论未变。

## 构建和发布缺口

1. `env-m0.ps1` 指向本机 .m0 的 Node、pnpm 和隔离配置。`Start-M0.ps1` 校验版本和 SQLite，再准备语音、下载二进制、构建 utility process，最后启动开发服务。缓存命中不能证明离线安装可用。
2. `desktop/scripts/validation/postinstall.mjs` 构建工作区运行时。`desktop/package.json` 的 build 包括运行时、类型检查、electron-vite 和 utility process。验证独立构建应在无参考子模块、无既有 dist 的新副本恢复固定工具链，执行冻结锁文件安装和 pnpm run build，再在隔离配置验证安装包。
3. `desktop/.github/workflows/ci.yml` 有 types、lint、main、packages、renderer 等分组。根目录未见 .github/workflows，嵌套工作流不会由根仓库自动发现。未运行远端 CI，需单列 Windows 工作台验收。
4. 下一道运行门槛是无单独 Hermes 源码部署的真实文件闭环。应核验随包执行器或内部实现的来源和依赖，再用合成目录复验沙箱、审批、拒绝、停止、异常恢复、独立校验及插件撤销。回放不能替代上述证据。

## 无参考仓库构建实测

在 .m0/standalone-01 新建隔离副本，只从 desktop 的 git ls-files --cached --others --exclude-standard 复制工作树文件，不带旧 node_modules、dist、out、参考克隆或 Git 历史。git init 后沿用 env-m0.ps1 注入的工具链与本机缓存，设置 CI=true，pnpm install --offline --frozen-lockfile 退出 0，下载数 0。pnpm run build 退出 0，随后使用本机 .m0/electron 作为 ELECTRON_OVERRIDE_DIST_PATH，Electron SQLite 内存库可打开，taskWorkbench.test.ts 拒绝与批准回放 1 passed / 15.4s。日志在 .m0/ind-install.log、ind-build.log、ind-smoke.log。

该副本取自 T25 中断输入复核增量之前，使用了本机工具链、依赖缓存和已有 Electron。仅证明桌面代码能脱离参考克隆构建并回放。全新机器安装、独立真实执行及更新机制仍待验证。

## T34 · 离线归档与恢复

2026-12-21 已在本机 Ubuntu x86_64、Python 3.14.4、bubblewrap 0.11.1 完成隔离迁移演练。以 Git 对象 89d051cef4283d8006fb52186e751282c05f9d42 导出源码，按固定 RECORD 清单校验并收集 5731 个依赖文件，排除工作树中的 .git、.hermes、.env 和 Python 缓存。解包后在断网的 bubblewrap 环境中只挂载新的运行时与系统 Python，隐藏原 /opt/openagent 路径。ACP 和 MCP stdio 导入通过，实际启动 acp_adapter.entry 并收到 initialize 协议版本 1。验证时不携带模型凭据。

本次内部归档 .m0/hermes-local-3f5420ec43b24833bd5bd1a6d0b13ae1.tar.gz 共 195760210 字节。导出和 Windows 复算 SHA256 一致，归档时间戳会影响重新导出的摘要。归档不提交、不外发。仅接受自己导出且有可信摘要的归档，摘要校验不代表发行签名。

~~~powershell
# 只读校验本次归档，临时解包，退出后清理
pwsh -NoProfile -File ./scripts/Restore-Hermes.ps1 -Archive ./.m0/hermes-local-3f5420ec43b24833bd5bd1a6d0b13ae1.tar.gz -ExpectedSha256 54192f29b8b4b8e5450e61d30ffc997aad41b4b2741e30314b3c50a9481c10be
# 从符合固定版本的本机安装重新导出，使用输出的新路径与摘要
pwsh -NoProfile -File ./scripts/Bundle-Hermes.ps1
~~~

Restore-Hermes.ps1 默认仅验证。显式传入 -Install 才会请求以 root 安装到 /opt/openagent，目标默认 Ubuntu，可用 -Distro 指定，已有路径一律拒绝覆盖。安装逻辑在临时目标目录验证过首次安装和重复拒绝，错误摘要被拒绝。没有改写实际安装。当前未在新发行版上运行完整模型任务。目标仍需 Linux x86_64、对应系统库、Python 3.14、bubblewrap 和 WSL。源码、Python 包及随附资源需在发布前逐项核对许可，尚未形成自动安装、升级、卸载与回退方案。严格独立检查仍返回 2。
