# M1 运行时实测与选型

**M2 首选执行器为 Hermes Agent，模型测试通过 WorkBuddy 网关的 `deepseek-v4.1-flash`（仅作 OpenAI 兼容模型调用，不是 WorkBuddy Agent），保留 DeepSeek Harness 作为第二适配器。** 继续用 Cherry 的 ACP 层隔离运行时。任务状态、审批和验收归桌面宿主。暂不开放真实项目无人审批写入。

## 实测

使用同一条英文指令读取 a.md、b.md，跳过已完成项，按原顺序写入 report.md，每行包含来源和待办，去掉复选框。独立校验三行内容、目录文件集和输入 SHA-256，忽略换行类型和全文首尾空白。每轮新建工作区和配置。重复同一任务只测本场景的稳定性。

| 服务 | Hermes | DeepSeek Harness |
|---|---|---|
| WorkBuddy 网关 / deepseek-v4.1-flash（模型测试） | 严格通过 3/3 | 握手和建会成功，首次推理收到 HTTP 400、11128，调用渠道未获批准。无有效模型样本 |
| Qwen2.5 7B，24,576 窗口 | 三次均因最低 64,000 要求未进入推理 | 严格通过 2/3，三轮待办和来源都正确，一轮多保留复选框 |
| Qwen2.5 7B，65,536 YaRN 窗口 | 三轮都写出报告，0/3 严格通过。均将第二项来源错写为 b.md | 三轮都写出报告，0/3 严格通过。两轮丢失全部来源，一轮来源正确，三轮都保留复选框 |

本地使用相同权重、服务和提示，运行时保留各自系统提示与工具定义。Hermes 限定文件工具，DSH 使用工作区工具。CPU 单槽、前缀缓存及部分请求排队影响耗时，不作速度排名。扩窗不能证明长文质量。不可从网关拒绝推断 DSH 推理质量，也不可将模型组合的表现归因于运行时本身。

## 决策依据

- **可用性**。Hermes 在指定网关从建会完成到文件验收分别为 13.13、14.55、12.93 秒。含冷启动为 72.22、64.09、53.45 秒，启动期间存在模型目录访问超时。DSH 的网关测试约 1.36 秒即建会，推理阶段遭拒。未更改用户网关。若以有限上下文的本地模型为主，优先考虑 DSH。
- **审批**。Hermes 每次编辑目标均向宿主请求授权，测试按精确路径批准一次。明确 reject_once 后目录不变，但模型重试了一次。另一次返回 cancelled 时等待 150 秒超时，Hermes 将取消视为查看器脱离。DSH 在 workspace-write 下直接写入，read-only 下申请授权，拒绝后目录不变。
- **中断**。Hermes 经 WorkBuddy、DSH 经本地 Qwen，在提交约 450ms 后发出中断，均返回 cancelled 和 confirmed。模拟进程退出均得到 ACP connection closed，目录不变。只覆盖写入前中断。Hermes CLI 退出后网关仍驻留，已清理测试进程。
- **验收**。两者均出现写入、回读和报告完成后仍不符合规则的实例。正式版应比对来源与内容，发现差异后允许一次修正，仍未通过则保留草稿并明确失败。

## 证据

[全部结果](results.json)由[独立校验器](verify.mjs)重新读盘生成。pass/fail 指产物，failure 指异常，故障注入中预期出现 failure。no-write 表示未写入。所有输入哈希均未改变。

- [Hermes 成果](../.m1/hermes-w1/work/report.md) · [工具事件](../.m1/hermes-w1/events.jsonl) · [DSH 网关错误](../.m1/dsh-p2/events.jsonl)
- [DSH 正确样本](../.m1/dsh-qa/work/report.md) · [格式偏差](../.m1/dsh-qb/work/report.md) · [Hermes 来源错误](../.m1/hermes-q64b/work/report.md) · [DSH 来源缺失](../.m1/dsh-q64a/work/report.md)
- [Hermes 拒绝](../.m1/hermes-wdeny/events.jsonl) · [DSH 拒绝](../.m1/dsh-qdeny20261220230040787/events.jsonl) · [Hermes 中断](../.m1/hermes-wcancel/events.jsonl) · [DSH 中断](../.m1/dsh-qcancel/events.jsonl)

计分目录为 hermes-w1 至 w3、两者 qa 至 qc、hermes-q64b 至 q64d、dsh-q64a 至 q64c。hermes-q64a 是服务仍报告 32,768 的探测。hermes-probe 缺 Git Bash，dsh-probe 缺 ACP 专用路由，已修正。hermes-r1 为取消审批超时。dsh-q1 首次冷运行 300 秒后超时，读完两份文件未写出，单独保留。后续本机复测上限为 900 秒。

## M2 计划

1. 复用 Cherry runtime registry，增加网关可用性、模型窗口预检和进程复用。拒绝时显示上游原因，不自动切换模型。
2. 在隔离暂存区执行，审批绑定路径和内容摘要，拒绝后拦截重复申请，宿主负责提交。先验证越界路径、符号链接和直接写入限制。
3. 落地独立校验器与事件记录，补测写入中断、重启恢复和真实桌面审批。未验证完整 GUI、长期记忆、多 Agent 或真实工作区隔离前，仅限测试工作区。

[环境和复测命令](README.md) · [测试入口](../Test-M1.ps1)
