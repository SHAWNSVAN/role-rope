# 项目指令

## 开发

- 先找根因，按清楚的输入、输出和状态修改。不要为单个失败案例加特判、阈值或兜底。
- 先查已有依赖、文档和类型定义。成熟库能降低复杂度时优先使用。
- 过时代码直接删除，不加兼容层或 fallback。默认不写注释，只保留反直觉约束。
- 修 bug 必须有回归测试。涉及状态核心时说明被破坏的不变量，并覆盖同类输入。
- 变好、变差或无影响的结论必须来自端到端运行，并与同条件基线对照；按项目约定记录证据。

## 文档

- 状态文档只写当前结论、已验证结果、注意事项和已定待办。细节放实验记录、笔记或 Rope，同一事实只写一处。
- 新规则先判断能否归入已有原则。会过时的事实写核验日期，长期代码引用写文件和函数。
- 修改现有项目指令文档前，先给用户审核差异。

## 提交

- 一个提交对应一件完整的事。标题写改了什么，正文写为什么改和放弃过的方案。
- 验证通过且用户同意后才合并；未获许可不合并、不推送。

## 多代理流程

- Coordinator 对用户负责，持有目标、范围、验收、验证结论和合并决定；任务按互不重叠的写入范围拆分，记录到 `.rope/issues/`。默认直接派发 Executor，多个独立任务直接并行；只在需要持续依赖决策、返工恢复、反复 checkpoint 或隔离大量中间上下文时增加 Orchestrator。`rope-go` 承担 parent 职能不额外开席。
- 派发用配置的 `{{dispatch.command}}`（dispatch agent：`{{dispatch.agent}}`）；Executor 用 `{{executor.host}}` / `{{executor.model}}` / `{{executor.thinking}}`，Orchestrator 用 `{{orchestrator.host}}` / `{{orchestrator.model}}` / `{{orchestrator.thinking}}`。不用宿主内置编排替代执行派发，非计划、深入调研、联网搜索任务也走同一路径。
- 派发前按任务性质选工作区：纯只读任务（含只读审查）可共享固定、稳定检出，派工消息带绝对角色文档与工单路径、目标 SHA 和只读范围，不生成或覆盖共享根 override，不套用要求先读 override 的固定首句；资料无效或缺失、基线漂移即停，不静默降级。写入或可能写入（含缓存、构建产物或索引）用独立 worktree，保留提交规则，宿主无法隔离时阻塞。
- Worktree override 固定为 `AGENTS.override.md`（不提交），由 `.rope/scripts/prepare-worktree-brief.mjs` 生成：Coordinator 和 Orchestrator 负责写入，Executor 和 Verifier 只读且不得修改；缺失或为空按角色报 `blocked`/`failed`。Worktree 派发提示首句固定为：`{{dispatch.promptPrefix}}`。
- 报告先落盘，再按可用通知通知直属上级收稿；通知只触发收稿，不作验收或授权。通知名义可用也可能丢失，收稿始终保留低频兜底与期限，不依赖可选观察者。可选外部观察者按任务和尝试去重，收拢同批普通结果并保留迟到报告；阻塞或失联不等批次，失联不等于失败，恢复前核实残留进程和工作区。仅文档协议，不实现守护服务，不声称已自动安装或保证投递。
- 稳定结果由 Coordinator 派独立只读 Verifier，席位顺序 {{verifier.seats}}；有席位状态记录先查并跳过失效席位。Executor 与 Orchestrator 不自行验收，Verifier 不开编排。
- 派出的独立子代理或终端完成后按 `{{dispatch.closeCommand}}` 或按 worktree 关闭，不保留已结束会话。
- 主分支 merge/push/publish 只在 Coordinator 主检出经 `.rope/scripts/delivery-gate.mjs` 凭用户审批证据 `.rope/issues/<slug>/approval.json` 执行；feature 分支不走此闸门；Orchestrator、Executor、Verifier 不执行主分支交付。
- 角色职责、边界、交接、checkpoint 与 gate 细节按需读 `.rope/roles/coordinator.md`、`.rope/roles/orchestrator.md`、`.rope/roles/executor.md`、`.rope/roles/verifier.md`。
- 面向用户的交接与报告格式按 `.rope/roles/coordinator.md`。
