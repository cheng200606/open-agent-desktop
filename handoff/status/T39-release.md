# T39 · Windows 发布预检

## 本机结果

在根仓库 c6e89a30 和当时未提交的桌面改动上运行 [Test-ReleaseReadiness.ps1](../../scripts/Test-ReleaseReadiness.ps1)，退出码 1，不能进入正式交付评审。本次预检不发布、不调用网关、不执行候选包、不修改系统安装。脚本只汇总文件和记录检查。重新构建、修改配置或提交后须重新运行。

- 版本字段 2.2.9 可解析，主进程、预加载、主窗口、终端服务和图标文件存在。未验证 out 产物新鲜度。该版本仍沿用上游包信息。
- [工作台历史证据](../../scripts/Test-WorkbenchEvidence.ps1)通过，含 4 种进程故障、4 个写入崩溃点、5 个主题和 4 项记忆操作。它们不能证明候选包的实际表现。
- 品牌、安装身份和升级策略均失败。package.json 使用 CherryStudio，打包配置沿用 Cherry Studio、com.kangfenmao.CherryStudio、cherrystudio 协议和原 NSIS 升级 GUID。默认更新源仍为 releases.cherry-ai.com，Windows 更新签名验证关闭。必须先分离产品身份并验证升级不会覆盖上游安装。
- 严格独立检查返回 2。wslHermesSandbox.ts 和 wslHermesTransport.ts 使用外置运行时。[离线迁移演练](T35-deploy.md)只在已有 WSL 上做过临时安装，仍缺无开发依赖的全新机器验收。
- 桌面 LICENSE 保留 AGPL v3 文本。复核 T35 表格的 87 个 Python 分发包，agent-client-protocol、resvg_py 缺许可标签，fetch-use、firecrawl-anydoc 缺单独许可文件。桌面第三方组件和原生库仍需逐项清点。需提交对应源码、声明、签名与许可审核记录。
- 检查时 desktop 与 scripts 工作树仍有改动，缺当前提交和版本绑定的 Windows 安装包及审核材料。没有完成安装、真实任务、升级、回退、卸载或 18 项交付评审，不能据此认定这些操作已失败。

## 复测与证据约定

在项目根目录用 PowerShell 7 运行。默认候选目录为 desktop/dist。可传入 -Candidate 指向独立本地目录，避免链接或网络共享。

~~~powershell
$json = pwsh -NoProfile -File ./scripts/Test-ReleaseReadiness.ps1
$code = $LASTEXITCODE
$report = $json | ConvertFrom-Json
$report.blockers
$report.checks
if ($code -ne 0) { throw 'Release preflight blocked' }
~~~

退出码 0 仅表明材料齐备，可以评审。任何非零值均应停止分发。脚本按当前 electron-builder.yml 简单标量写法检查 Windows 配置，复杂 YAML 或改用其他构建配置时需要同步调整。主仓库的 desktop 与 scripts 必须干净。证据目录内 release.json 采用以下约定。

| 字段 | 约定 |
| --- | --- |
| version、commit | 匹配 package.json 和根仓库 git rev-parse HEAD 的完整字符串 |
| installer | 包含 file、sha256 的对象，文件名为产品名-版本-x64-setup.exe 或 arm64 对应名称 |
| source、notices | 各一个带 file、sha256、installerSha256 的对象。源码为 zip 或 tar.gz，声明为文本、JSON、Markdown、日志或 PDF |
| signature、licenseReview、cleanInstall、realTask、upgrade、rollback、uninstall、tests、acceptance | 同 notices 并要求 passed 为布尔真，报告应注明验证环境与结果。签名报告需记录系统验签结果与签署主体 |
| acceptance.checks | 按[最终交付 18 条](../../docs/phase0/04-capability-gap.md)第 5 节顺序给出 18 个布尔值，全部通过才允许评审 |

文件引用使用同目录简单文件名，摘要按附件本身和安装包分别计算。已用 T35-deploy.md 实测附件函数，正确摘要通过，错误摘要、带父目录路径均拒绝。候选材料应来自可信构建和复核流程。此脚本不能判断报告内容真实性、签名可信度或条款适用性，仍需人工核验和正式发布决策。
