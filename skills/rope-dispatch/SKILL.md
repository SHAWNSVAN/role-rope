---
name: rope-dispatch
description: Prepares workspaces, selects configured seats, and launches host-native workers for Rope roles. Use when dispatching an Executor, Orchestrator, or Verifier, or before writing a dispatch brief.
---

# Rope Dispatch

Trigger: WHEN a Coordinator or Orchestrator dispatches a managed worker, or prepares dispatch materials, THEN follow this skill in full. Rules for task-document publication review stay in `rope-go` (`references/execution-rules.md` Task-document publication review); must-fix findings block publication.

## Workspace and dispatch materials

- WHEN 纯只读任务（含只读审查）THEN 共享固定、稳定的检出：派工消息带绝对角色文档与工单路径、目标 SHA 和只读范围；不生成或覆盖共享根 override，不套用要求先读 override 的固定首句；资料无效或缺失、检出 HEAD 偏离目标 SHA 即停，不静默降级。
- WHEN 写入或可能写入（含写缓存、构建产物或索引的测试）THEN 用独立 worktree：先用宿主原生工作区创建路径建立 worktree（不立即启动 agent），用宿主命令解析当前 shell 的 worktree selector（不自己解析路径或列出全部 worktree），再在安装了 `.rope/scripts/` 的项目检出根目录运行 `.rope/scripts/prepare-worktree-brief.mjs <worktree> <role> <issue-file>`。目标 worktree 可没有未提交的 `.rope`，工单文件传绝对路径但正文忽略；生成 `AGENTS.override.md`（只含入口规则 + Role contract，不含任务内容或 `Base:`/外部交付元数据），不提交；失败或为空报 `blocked` 不派发，不用在写入 brief 前启动 agent 的创建路径，宿主无法隔离时阻塞。
- 工单正文与元数据由 `--spec-file` 的 spec/brief 或绝对工单路径承载，至少其一；元数据一行格式照抄（Verifier 用 `Merge evidence:`，其余省略）：`Base: <sha> | Delivery tool: \`<delivery-gate.mjs>\` | Target repo: \`<repo>\` | Delivery config: \`<config>\` | Evidence root: \`<root>\` | Issue slug: \`<slug>\` | Merge evidence: write the final independent verdict directly to \`<root>/.rope/issues/<slug>/verdict-<sha>.md\` for candidate \`<sha>\`.`。接收方按派工消息先读对应角色与工单。

## Seat and brief

- 席位：编程、代码、强推理类用 `{{executor.host}}` agent 的 `{{executor.model}}` 模型、思考强度 `{{executor.thinking}}`；文本、办公、日常类用 `{{executorText.host}}` agent 的 `{{executorText.model}}` 模型、思考强度 `{{executorText.thinking}}`；Orchestrator 用 `{{orchestrator.host}}` agent 的 `{{orchestrator.model}}` 模型、思考强度 `{{orchestrator.thinking}}`。派工首行为 `{{dispatch.promptPrefix}}`。派 Executor 或 Orchestrator 时若 `{{dispatch.executorSkillPrompt}}` 非空，将其原样写入派工说明或 spec 首行；为空不注入，不含 Verifier。不用本地内置子代理工具替代，非计划、深入调研、联网搜索类任务也走同一路径。
- `{{dispatch.command}}` 按宿主原生编排派发；宿主派发的 worker 通信、确认、等待与恢复只用宿主注入的原生编排协议，MUST_NOT 复制或硬编码宿主 CLI 命令与参数。手动启动的 Coordinator 没有 worker preamble，用 `{{dispatch.command}}` 派发受管 worker、`{{dispatch.closeCommand}}` 释放已结算 worker、`{{dispatch.resumeCommand}}` 续接或恢复停止的 worker；不依赖可选插件，也不要求自己的会话出现 worker preamble。
- 配置启动命令的第一个可执行项就是宿主编排 CLI；用该 CLI 对应子命令的 `--help` 查本机实际参数、标识和输出格式，不把整套宿主 flags、固定标识或等待操作抄进角色文档。派发前确认工作区、当前终端和原生 Run 绑定；收到宿主通知时执行通知给出的命令，不自行拼接固定参数。核实送达、状态或恢复时以宿主原生结果为准，不凭空造标识或信号。派出后按本轮 task/dispatch 的接收端输入或执行证据确认一次送达，记录标识和报告位置，随后结束本轮等待宿主原生唤醒，不启动 Monitor、观察脚本或 sleep 轮询。

## Seat tool and failures

- 通过 `.rope/scripts/dispatch-seat.mjs dispatch` 按所选席位 harness argv 模板启动；固定角色按 `--role` 查配置席位，Verifier 用 `--role verifier --executor-model <实际执行者模型>` 按配置顺序跳过同族与发起方本地失效席。`--worktree` 传真实目录路径，不用选择器；`--terminal new` 派发前校验目标目录 `AGENTS.override.md` 存在且非空，缺失即报错不启动，续派不校验。`preview` 按需运行，仅在看 `idle-subagents` 空闲列表（handle + 上次标题）或核对 argv 时调用。`--terminal` 与 `--keep-open keep|close` 必填：续派填上次回执 handle，新开填 `new`，由主代理自行判断；需保留终端供续派时用 `keep`，由协调组在任务线结束时手动释放。脚本只查宿主终端表与子代理表：handle 不存在或非空闲即报错，不自动选择或回收。记录宿主返回的 task/dispatch 标识和收稿位置。该工具服务预览、新建与续派；直接回复与恢复走宿主原生入口。
- 失效只记在发起派工 worktree 的 `.rope/seat-failures.local.tsv`（每行三列 TSV：席位 `host/model`、原因、可空的带时区 ISO 8601 恢复时间），由人增删行；脚本只读，不自动记录失败、不推断输出、不自动换席。启动或运行失败向调用方明确报错并透传输出与退出状态；指定窗口的回复、续派和恢复继续用宿主原生命令。
- WHEN 独立受管 worker 已结算且不再需要会话 THEN 按 `{{dispatch.closeCommand}}` 释放，不保留已结束会话；若宿主自动释放已结算 worker，先查释放计划或状态，仅在需要提前释放或清除保留时执行，结果未知时先核实再处理。
- WHEN 实际需要的宿主能力不可用（找不到宿主编排 CLI、无法确认工作区/终端/原生 Run 绑定、查不到原生状态或没有可用恢复入口），或宿主派发的 worker 缺少注入的原生编排协议 THEN 报 `blocked`，不凭空造 task/dispatch 标识或信号。

## Verifier seat selection

- WHEN 非主分支内部任务可疑、高风险、同类重复失败或证据争议 THEN 派独立只读 Verifier；主分支交付仍须独立 Verifier 验收，不绕过。按 {{verifier.seats}} 配置顺序选席位：需看空闲列表时才运行 `.rope/scripts/dispatch-seat.mjs preview --role verifier --executor-model <实际执行者模型>`，否则直接 `dispatch`；按配置席位携带的 `family` 跳过与执行者同族候选，并跳过发起方本地失效席（到期行自然失效，删行即解冻）。手填模型未知或缺失 `family` 为输入错误，无候选时明确报错，不得凭模型名猜测或越过错误继续选后面的候选。Executor 与 Orchestrator 不自行验收，Verifier 不开编排。

详细字段与工具契约见 `rope-init` 的 [role-kit-config.md](../rope-init/references/role-kit-config.md)（Fields、Harness Templates、Dispatch Seat Selection Tool、Worktree Override）。
