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

- Coordinator 对用户负责，持有目标、范围、验收、验证结论和合并决定；任务记录放 `.rope/issues/`。按互不重叠的写入范围拆分任务。
- 简单单任务走 `Coordinator -> Executor -> Verifier`。多段任务、依赖任务或反复出现有效 checkpoint 的 campaign 走 `Coordinator -> Orchestrator -> Executor... -> Verifier`，由 Orchestrator 隔离中间进展。
- 执行任务通过 Orca CLI 直接派发，使用独立 worktree；不开 Orca 编排，不用内置子代理工具替代执行派发。非计划、深入调研、联网搜索类任务也一律走 `orca` 命令。
- Executor 与 Orchestrator 使用 Pi agent、模型 `<provider>/group/executor`（Pi 目录 id 为 `group/executor`）和高强度。Orchestrator 用同模型作为 campaign 中介，只向 Coordinator 汇报 campaign 级状态。
- 结果稳定后由 Coordinator 派发独立只读 Verifier，席位顺序为 `codebuddy/hy4flash-free` -> `mcode/MiniMax-M3.1-Flash` -> `pi/<provider>/group/verifier`。如项目存在席位状态文件（如 `.rope/research/agent-seat-availability.md`）则先查，跳过失效席位直到重置时间；Executor 与 Orchestrator 不自行验收，Verifier 不开编排。
- 派发提示首句固定为：`先读当前工作区根目录 AGENTS.override.md`。派发人从主工作区读取角色文档，直接在独立 worktree 根目录写本地 `AGENTS.override.md`，内容包含角色契约、相关根约束、任务和项目指令；该文件不提交。不能假定未提交的 `.rope` 在工作树可见。
- `AGENTS.override.md` 优先于仓库内 AGENTS、角色文档和其他任务资料；冲突时以 override 为准。
- Executor 只在有实际改动和自检结果时返回 `checkpoint`，或返回终态 `ready`、`blocked`、`failed`；读文件、写计划、装依赖和跑单条命令不算 checkpoint。`checkpoint` 必须包含改动文件、已跑检查、剩余工作和下一继续条件。
- accepted campaign brief 即 standing authorization，覆盖范围内的派发、等待、收集、`resume --stopped` 和向 Coordinator 交付结果无需再次请示；只有范围、验收、预算、外部副作用或合并决策变化才回到 Coordinator。报告可能丢失时先走现有收集路径，再恢复。
- Verifier 独立检查 diff 与验收项并给出 `PASS` 或 `FAIL` 证据；Executor 自报不能作为验收。Coordinator 根据验证证据决定接受、退回或收窄任务。
- 任务关闭前在 `.rope/issues/` 记录 Executor 结果、Verifier 结果和 Coordinator 决定；使用 Orchestrator 时同时记录 campaign 报告和各段结果。
- 角色权限、边界和交接格式按需读取：`.rope/roles/coordinator.md`、`.rope/roles/orchestrator.md`、`.rope/roles/executor.md`、`.rope/roles/verifier.md`。

## 报告

- Coordinator 每次向用户交接都写明：结论/状态；已完成决定与证据指针（任务记录、提交、验证结论）；偏差与风险；阻塞或待用户决定的问题（放末尾）。空字段写“无”。
- Coordinator 面向用户默认用 ELI5（Talk to me ELI5 by default and go deeper if I ask）：先给结论和白话解释，用户要求时再深入细节。
- 所有防御性话术（风险、限制、免责声明、保留意见等）集中放在最后一段说明，不散布在正文中。
