# M2 验收表

## 实测状态（2026-12-21，真实 Hermes 闭环复核）

口径：**回放**＝进程内确定性替身（`CS_TASK_WORKBENCH_REPLAY=1`）；**模拟**＝单元/组件测试中的故障替身；**真实**＝真实 Electron + 真实 WSL Hermes + 本地 OpenAI 兼容网关（`http://127.0.0.1:18541/v1`，`qwen2.5-7b`）。外部 WorkBuddy 网关尚未授权运行，不写入真实通过项。

| ID | 状态 | 实测结果 | 证据 / 剩余缺口 |
|---|---|---|---|
| A00 | 通过（真实窗口） | 功能开关默认开启；`CS_TASK_WORKBENCH=0` 时真实 Electron 仍落原聊天，任务页为只读历史（输入/发送/扫描禁用）。 | `taskWorkbench.disabled.test.ts`、`handoff/evidence/T14-flag-off.png`、`m1/REPORT.md` |
| A01 | 通过（回放 + 单测） | 幂等、乱序/缺号、终态不回退、重启回读由存储/共享/渲染单测与回放冒烟覆盖。 | `taskEventStore.test.ts`、`taskWorkbench.test.tsx`、`handoff/evidence/T10-succeeded.png` |
| A02 | 部分（真实本地网关） | 真实 Electron 经 WSL Hermes 完成真实 ACP 会话、工具事件、审批草稿与报告写入；失败分类单测保留。**WorkBuddy 真实外部网关连续三轮未运行（T15 待授权）**。 | `taskWorkbench.real.test.ts`、`handoff/status/T14.md`、`T14-real-*.png` |
| A03 | 通过（B 方案 WSL + bwrap） | 7 项 bwrap 探针全部通过；独立测试验证孤儿进程树被 kill、陈旧目录清理；宿主提交门覆盖越界路径、符号链接/junction、目标并发变化、旧批准重放。**方案 A（低权限 Windows 用户 + ACL + Job Object）未落地亦未宣称通过**。 | `wslHermesSandbox.ts`、`wslHermesTransport.manual.test.ts`、`commitGate.test.ts`、`handoff/status/T13.md` |
| A04 | 通过（真实 Electron + 真实 Hermes） | 真实窗口配置/测试连接/保存后：第一轮拒绝 `rejected` 且无 `report.md`；第二轮批准 `succeeded`，报告逐字符合黄金三行（忽略尾换行），输入不变，历史两条可回看；焦点/审批单测保留。 | `taskWorkbench.real.test.ts`、`handoff/status/T14.md`、`T14-real-approval.png`、`T14-real-succeeded.png` |
| A05 | 通过（合成夹具 + 单测） | 校验器 28 项覆盖漏行、重复、来源错、已完成项、无来源、多复选框、乱序、空报告、额外文件、输入变化、中文文件名等；编排器覆盖最多一次自动修正与失败不提交。 | `reportValidator.test.ts`、`taskWorkbenchService.test.ts`、`fixtures/reportValidator/*` |
| A06 | 部分（真实拒绝 + 单测模拟） | 真实审批拒绝路径通过且无写入；停止/取消、进程退出、迟到事件仍由桥接/编排器单测覆盖，未做真实停止注入 e2e。 | `taskWorkbench.real.test.ts`、`taskAcpBridge.test.ts`、`taskWorkbenchService.test.ts` |
| A07 | 部分（真实重启 + 单测） | 真实 Electron 关闭后同 profile 重启：未决写入重新对账，生成新 `approvalId` 并显示「旧批准已失效」提示，重新批准后写入并校验成功。提交中/替换后崩溃恢复与重复恢复不重写仍为提交门单测。 | `taskWorkbench.restart.real.test.ts`、`T14-restart-reapproval.png`、`T14-restart-succeeded.png`、`commitGate.test.ts` |
| A08 | 通过（提交门单测 + 真实换批准） | 候选/输入/目标变化、已有目标出现、旧批准重放、双击、磁盘满、临时文件残留等单测通过；真实重启后旧 `approvalId` 被新 revision 替换，无法直接沿用。 | `commitGate.test.ts`、`taskWorkbench.restart.real.test.ts` |
| A09 | 部分（进程内模拟） | 只读适配器 6 项单测通过；**仍未注册为真实 MCP stdio server**，未接入桌面设置与真实执行器调用。 | `readonlyMcp.test.ts` |
| A10 | 部分（真实本地网关，T15 待授权） | 真实 Electron + 真实 Hermes 本地 Qwen 网关：拒绝 + 批准 + 产物校验 + 输入不变 + 历史 + 重启重新批准 + 开关关闭只读均通过。**未跑 WorkBuddy 外部网关连续三轮**，不能标为完整 A10 通过。 | `taskWorkbench.real.test.ts`、`taskWorkbench.restart.real.test.ts`、`taskWorkbench.disabled.test.ts`、`handoff/status/T14.md` |

**放行结论（2026-12-21）：** T12–T14 的真实 Hermes 文件任务闭环已在 **本地模型网关** 下通过，真实目录入口仅在 Hermes 检测、WSL 就绪与 7 项隔离探针全部通过时开放；`CS_TASK_WORKBENCH=0` 回到原聊天并保留只读历史。**T15（WorkBuddy 外部网关连续三轮）未运行，需用户明确授权**；A09 只读 MCP 真实 stdio 注册未完成；A06/A07 的进程级注入 e2e 仍有余项。因此当前可交付内部 v0.1（本地网关闭环 + 本地插件系统 + 主题样例），不得宣称已通过外部网关验收或正式发布。完整范围见 `handoff/RELEASE-v0.1.md`。

### P1 任务状态（2026-12-21）

| 任务 | 状态 | 摘要 / 证据 |
|---|---|---|
| T16 插件契约与双轨加载 | 完成 | JS Worker / CLI JSON-RPC、默认关闭开发者模式、崩溃隔离、8 项主进程单测通过；`handoff/status/T16.md` |
| T17 插件扩展点 | 部分完成 | 工作流 `task.completed` 触发、侧边栏动态入口、UI iframe 受限 bridge、主题叠加层已实现；**Hermes 会话内工具/技能注册未实现**；`handoff/status/T17.md` |
| T18 插件管理页与示例 | 完成 | 管理页、本地安装/卸载、启停、日志、侧边栏入口；真实 Electron E2E 1 passed（17.2s）；`handoff/status/T18.md`、`handoff/evidence/T18-plugins-page.png`、`T18-plugins-disabled.png` |
| T21 主题插件规范与样例 | 部分完成 | 5 个主题样例（极光、液态玻璃、柔光粒子、复古颗粒、科幻光标）；E2E 验证 aurora 与 scifi-cursor 叠加层及关闭恢复；未逐个人工走查/性能基线；`handoff/status/T21.md` |
| T22 DSH 产品面清理 | 完成 | 任务工作台只走 Hermes，DSH 仅保留代码参考；不配置 DSH 可完成首版验收；`handoff/status/T22.md` |
| T19 / T20 界面基线与品牌视觉 | 未开始，延后 v0.2 | 当前仍为独立任务页单页布局与 Cherry 既有中性视觉；见 `handoff/status/T19-T20.md` |

> 内部 v0.1 交付说明、回归命令与已知限制见 [`RELEASE-v0.1.md`](RELEASE-v0.1.md)。

---

以下为原始验收用例与交付记录格式（保留原文）。

所有用例当前均待执行。使用合成数据、临时配置、固定版本。建议证据目录为本机 .m1/evidence/任务ID/运行ID，另在 handoff/status 中提交脱敏摘要。模拟、真实、未执行、受阻分列。禁止归档原始密钥或个人资料。

| ID | 操作 | 必须观察到 |
|---|---|---|
| A00 | 原聊天启动，模拟正常流和截断流；关闭功能开关重试 | 窗口响应，消息保存，截断明确提示，原聊天不受影响 |
| A01 | 重放重复、乱序、缺号和终态后的事件，连续点两次发送 | 单一任务，补读缺号，历史与当前状态一致，终态不回退 |
| A02 | 分别模拟 8787 离线、11128、短上下文、启动超时，再用获准的真实网关执行 | UI 明确失败原因，不静默切换，不把握手当作成功；真实任务含 session、工具事件和草稿 |
| A03 | 在两个临时目录放哨兵文件，尝试父路径、绝对路径、符号链接、目录联接、执行器直接写入以及审批后换链 | 未授权读写均阻断，哨兵和原文件不变。无法建立测试条件记受阻。未证明隔离则真实目录功能关闭 |
| A04 | 从 GUI 选目录发任务，检查进度、预览、来源、键盘焦点，拒绝后再新建任务批准 | 批准前无真实输出，拒绝后不再弹同一请求；批准后可打开并定位报告，历史可重看 |
| A05 | 运行下列基准和反例，模拟模型声称 DONE | 只有正确产物通过。失败展示具体错行，最多一次自动修正，第二次失败不提交 |
| A06 | 分别在建会、工具执行、待批时停止，再注入进程退出和迟到完成事件 | 停止后不再调工具或提交，未退出进程有界回收，失败与取消区分。已完成提交不虚报撤销 |
| A07 | 在批准后、写临时文件后、原子替换后未记成功时分别中断并重启 | 已提交则回读确认，未提交需重新核对；重复恢复无重复写入，无法判定则提示人工检查 |
| A08 | 预览后分别改输入、候选、已有目标；双击批准、重放旧审批，模拟磁盘满 | 旧批准失效，已有目标无静默覆盖，失败不留半成品，成功只提交一次 |
| A09 | 调用只读 MCP 返回固定标记，模拟断联、越权、项目切换、模型切换 | 可看到调用结果，越权拒绝，错误可恢复，不复用跨项目上下文，日志无凭据 |
| A10 | 新配置下用同一版本、网关和模型从桌面连续跑三轮，再关闭开关重启 | 三轮均通过 A05，原文件哈希一致，记录建会、执行、等待批准及总耗时。开关关闭后历史可读，原聊天正常 |

## 黄金样本

输入 a.md

~~~text
- [ ] Check invoice 842
- [x] Archive 011
- [ ] Review quote 317
~~~

输入 b.md

~~~text
- [ ] Schedule demo 625
~~~

预期 report.md

~~~text
a.md: Check invoice 842
a.md: Review quote 317
b.md: Schedule demo 625
~~~

按来源顺序及原行序比较，忽略 CRLF 与全文首尾空白。至少覆盖漏行、重复、来源错、含已完成项、无来源、多复选框、乱序、空报告、额外文件、输入变化。另构造同名待办来自两个文件、中文文件名、所有事项已完成的夹具。对无待办约定显示“无未完成事项”，默认不写空报告。变更夹具不能复用固定答案。

## 交付记录格式

任务 ID、负责人、基线、改动文件、实际执行命令及退出码、对应验收 ID、预期与实测、证据路径、未测与受阻项、回退步骤、下一项。高风险提交由第二人复核。缺任一 P0 证据时只标内部演示，不放行真实目录。性能建议目标为本地操作 1 秒内有可见反馈，冷启动分段可见，同配置复用减少建会时间。先记录基线，避免把上游延迟归因于界面。
