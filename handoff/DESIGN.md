# 产品目标与架构决策

## v0.1 的用户承诺

Windows 用户在现有 Cherry 会话中选定目录，输入“读取 a.md 和 b.md，汇总未完成任务，按来源生成 report.md”，看到当前动作和待办来源，检查拟写入的差异，批准后打开经核验的文件。随时可停止。拒绝、失败、重启后能知道磁盘上实际发生了什么。先支持 UTF-8 Markdown 单输出，其他任意文件任务不能套用这个校验器显示“已验证”。

| 阶段 | 用户可见交付 | 放行依据 |
|---|---|---|
| M2a 内部演示 | 合成目录、可回放事件、真实 Hermes 联通、生成草稿 | 桌面真实提交一次，离线可重放，原目录不变 |
| M2b v0.1 | 来源核对、差异审批、可靠提交、停止、历史和一项只读 MCP | 验收表 P0 全过，真实同配置连续三轮通过 |
| M3 v0.2 | 第二运行时可选、项目记忆可编辑删除、长任务压缩、断点恢复 | 切换仅对新任务生效，压缩保留约束，跨项目零召回，恢复不重复写入 |
| M4 v0.3 | 受控浏览器本地表单、Windows UI Automation、只读子任务 | 每项分开评审。可接管、停止后无新操作、外发单独批准、子任务不得提交文件 |

v0.1 不含插件市场、全桌面自主控制、多人同步和安装包发布。按开源衍生项目规划，分发前核查 Cherry AGPL、品牌、第三方声明与源码交付。以上版本、排期与指标为建议目标，可随实测调整。

## 技术取舍

保持 Cherry Electron + TypeScript 和现有 ACP。默认执行器候选 Hermes，模型测试使用 WorkBuddy 网关的 `deepseek-v4.1-flash`（仅作 OpenAI 兼容模型调用，不是 WorkBuddy Agent），DSH 作为备选。WorkBuddy 127.0.0.1:8787 只是本机的 OpenAI 兼容模型网关，数据会发往外部。选择模型时显示数据去向，禁止自动切换供应商。Hermes 在 M1 指定网关 3/3 正确，建会中位数 49.54 秒，建会后中位数 13.13 秒。DSH 遇到上游 11128，建会成功不代表推理可用。Hermes 最低窗口 64000，本机 Qwen 24576 下 DSH 严格通过 2/3。扩至 65536 后两者均 0/3，Hermes 错标来源，DSH 漏来源或多复选框。重复小样本不能证明通用优势。

### 代码地图（相对 desktop）

| 职责 | 先读的现有文件 | 拟扩展边界 |
|---|---|---|
| 运行时选择与生命周期 | src/main/ai/runtime/registry.ts、acp/acpPresets.ts、acp/AcpConnection.ts、acp/AcpProcess.ts（后三者相对同一 runtime 目录） | 使用已有会话创建、interrupt、shutdown。复用连接前核对项目、身份、模型、配置版本，切换时销毁旧上下文 |
| 协议与授权 | packages/agent-runtime-acp/src/host.ts、src/main/ai/runtime/acp/acpPermissionPolicy.ts、packages/agent-runtime-hermes-acp/src/adapter.ts、packages/agent-runtime-deepseek-harness-acp/src/adapter.ts | 工具回调转事件，显式 reject_once 拒绝，取消走 interrupt。默认拒绝未声明工具，不能依赖工具标题鉴权 |
| 状态与持久化 | src/main/data/services/AgentSessionService.ts 及同级测试 | 先盘点既有表、服务和 IPC，缺字段再增量迁移。主进程唯一写入，渲染层按序订阅 |
| 工作台 | src/renderer/components/chat/messages/tools/agent/AgentToolCallCard.tsx、src/renderer/components/composer/variants/PermissionRequestComposer.tsx | 复用现有工具卡和审批区。显示模型、阶段、摘要、停止、来源行、差异、打开结果与失败原因；普通聊天保持原样 |

### 建议契约，T01 按现有类型落实

- Task 含 id、sessionId、workspaceId、runtime、model、state、revision、attempt、lastSeq、inputHashes、artifact、errorCode。事件含 taskId、seq、eventId、timestamp、type、payload。对 taskId + seq 唯一约束，重复事件幂等，缺号从持久化补读。仅记录必要摘要，不存密钥、原始思维链或完整输入。
- 创建任务返回 taskId。停止、批准、拒绝均携带 taskId 与期望 revision。批准还绑定规范目标、旧文件哈希或不存在标记、候选内容哈希、一次性审批 ID。拒绝后终止本次提交，不能自动再次询问。渲染层不持有直接写盘权限。
- 主路径为 queued → preparing → running → validating → awaitingApproval → committing → succeeded。校验失败最多返回 running 一次，只传缺失、错源等差异。超限 failed，显式拒绝 rejected，停止经 cancelling 到 cancelled。断联进入 interrupted 或 failed。终态不被迟到事件覆盖。提交已经发生时据实展示，不能宣称已撤销。
- 选定输入经授权复制到隔离暂存区，执行器不接触原目录。验证 OS 访问限制、绝对路径、父路径、链接、目录联接与现有目标冲突。不能证明隔离时只允许纯合成目录或宿主提供只读内容并禁用执行器本地写入和命令能力。仅设置 cwd、ACP、提示词或拷贝文件不足以隔离。无法约束则关闭真实工作区入口。
- 校验器独立解析未勾选行，按来源、行号和文本保留重复项，对照输出有序列表。审批后重查输入、目标和候选哈希，变化即失效。记录提交意图，同目录临时文件写入后原子提交，回读核对哈希，再发成功事件。重启遇未决提交先比对磁盘，匹配则补记成功，不匹配交用户处理。禁止自动重放写操作。
- UI 区分执行器内部工具授权和最终用户文件批准。DSH workspace-write 可直接修改工作区，正式接入先用受限模式。工具拒绝、模型拒绝、上下文不足、校验失败、超时和进程退出分别提供可执行的恢复操作。关闭新功能开关后回到原聊天，历史只读保留。
