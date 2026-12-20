# M1 运行时接入与复测

在项目根目录使用 PowerShell 7。先运行 M0 的依赖安装和运行时构建。当前机器已经完成。测试无需打开 Electron。

## 实际接入边界

[run.mjs](run.mjs) 载入 desktop/packages 下构建的 connectAcpStdio、hermesCli、dshCli、hermesAcpAdapter 和 dshAcpAdapter，通过 initialize、create 和 runPrompt 执行。每次生成独立配置、工作目录和日志，初始文件为 a.md 与 b.md。没有修改桌面偏好、个人 .dsh 或 .hermes，没有把测试网关设为全局默认。仍需在 M2 将选择、审批和校验接入正式界面。当前测试仅使用自产数据，进程仍具有当前 Windows 用户权限，不是操作系统沙箱。

- Hermes 使用 .m1/h314 的 Python 3.14 虚拟环境，安装 .m1/hermes 的 acp 扩展。使用自定义 Chat Completions 接口和文件工具集，显式指定本机 Git Bash。Python 3.12 安装只解析出少数依赖，未用于计分。
- DeepSeek Harness 使用 .m1/dsh 下的 npm 包与 M0 Node。按 Cherry 的 ACP 启动参数加载 acp 与 llm-pi-ai 配置补丁。使用 CLI 的工作区写入或只读模式。npm 对四个包提示安装脚本未获批准，当前文件读写已实测，未验证终端和原生扩展。
- 两者用同一提示、同一合成输入和同一评估器。Hermes 只对精确命中本次 report.md 的编辑请求批准一次。DSH 工作区模式可直接写入，其他审批一律拒绝。不要把该测试策略用于真实工作区。

## 复测入口

~~~powershell
# 网关由用户管理。以下命令会把合成任务发送给 WorkBuddy 上游。
./Test-M1.ps1 -Runtime hermes -Provider workbuddy -Case task
# 本地对照先在另一个终端执行下面一行。完成后 Ctrl+C 停止。
./m1/Start-Qwen64.ps1
# 确认本地服务启动后，在项目目录依次运行
./Test-M1.ps1 -Runtime hermes -Provider qwen -Case task
./Test-M1.ps1 -Runtime dsh -Provider qwen -Case task
./Test-M1.ps1 -Runtime dsh -Provider qwen -Case deny
./Test-M1.ps1 -Runtime hermes -Provider qwen -Case cancel
./Test-M1.ps1 -Runtime dsh -Provider qwen -Case crash
node m1/verify.mjs
./m1/close-idle.ps1
~~~

task 检查报告、原始文件哈希及目录内容。deny 检查无写入，另查事件中是否实际请求审批。cancel 在提交约 450ms 后请求中断，crash 在约 400ms 后结束测试子进程。二者只覆盖早期中断。测试目录名以 q 表示本机，w 表示 WorkBuddy。每个目录的 events.jsonl 记录相对毫秒、工具状态和结束原因，answer.txt 为文本输出，work 为最终磁盘状态。仅在测试结束后运行清理脚本，脚本按 PID、项目虚拟环境命令行及退出事件识别本项目残留网关。不要提交 .m1 或 .m0。

[Start-Qwen.ps1](Start-Qwen.ps1) 使用本机已有的 Qwen2.5 7B 和 llama.cpp，在 127.0.0.1:18541 提供单槽 CPU 推理。[Start-Qwen64.ps1](Start-Qwen64.ps1) 使用相同权重，按原始训练窗口 32768 开启两倍 YaRN，运行时覆盖 qwen2.context_length，配合 -c 65536。已核实 /props 和启动日志的实际槽位大小，未验证满窗口质量。原始模型文件未被更改。模型和 Git 路径是本机绝对路径。真实测试不依赖外部 Hindsight 凭据。
