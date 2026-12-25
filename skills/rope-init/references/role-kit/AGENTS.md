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

- Coordinator 对用户负责，持有目标、范围、验收、验证结论和合并决定；任务记录放 `.rope/issues/`，按互不重叠的写入范围拆分任务。
- 简单单任务走 `Coordinator -> Executor -> Verifier`；多段任务、依赖任务或反复出现有效 checkpoint 的 campaign 增加 Orchestrator 隔离中间进展。
- 执行任务通过配置的派发命令 `{{dispatch.command}}`（dispatch agent：`{{dispatch.agent}}`）直接派发到独立 worktree；不使用宿主内置编排替代执行派发。非计划、深入调研、联网搜索类任务也一律走同一派发路径。Executor 使用 `{{executor.host}}` agent、模型 `{{executor.model}}`、思考强度 `{{executor.thinking}}`；Orchestrator 使用 `{{orchestrator.host}}` agent、模型 `{{orchestrator.model}}`、思考强度 `{{orchestrator.thinking}}`。
- 派出的独立子代理或终端在完成任务后必须关闭（如 `{{dispatch.closeCommand}}` 或按 worktree 清理），不要保留已结束的会话；它们仍占用内存。
- 稳定结果由 Coordinator 派发独立只读 Verifier，席位顺序 {{verifier.seats}}；如项目存在席位状态记录则先查并跳过失效席位。
- 派发提示首句固定为：`{{dispatch.promptPrefix}}`。
- Worktree 本地 override 固定为 worktree 根目录 `AGENTS.override.md`（不提交）。派发前用项目脚本 `.rope/scripts/prepare-worktree-brief.mjs <worktree> <role> <issue-file> [base]` 生成；生成规范：以 worktree 根 `AGENTS.md` 全文为起点（保持原文与顺序，不摘要不改写），只删除当前子角色不需要的章节（Executor、Verifier、Orchestrator 删除完整 `## 多代理流程` 节），其余章节全部保留，再追加 `## Role contract`（`.rope/roles/<role>.md` 全文）和 `## Task`（issue 原文，可选 `Base: <sha>`）；所需内容全部内联，不依赖未提交 `.rope`，不写凭据。Coordinator 和 Orchestrator 负责写入，Executor 和 Verifier 只读且不得修改；override 缺失或为空时按角色报 `blocked`/`failed`。
- 角色职责、判断、权限、边界、交接格式、checkpoint 语义、Verifier 证据、任务关闭记录、报告格式和合并前 gate 流程按需读取：`.rope/roles/coordinator.md`、`.rope/roles/orchestrator.md`、`.rope/roles/executor.md`、`.rope/roles/verifier.md`。

## 报告

- 面向用户的交接与报告格式按 `.rope/roles/coordinator.md`。
