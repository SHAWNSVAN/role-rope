---
name: rope-collect
description: Collects host-native worker reports, reconciles Required-evidence, and resumes or releases settled workers for Rope roles. Use on completion, question, or escalation signals, or when recovery is needed.
---

# Rope Collect

Trigger: WHEN a completion, question, or escalation signal arrives, or when delivery confirmation, Required-evidence reconciliation, or worker recovery is needed, THEN follow this skill in full.

## Signal and report collection

- 报告先落盘，再按宿主原生编排协议发出完成、提问或升级信号，由直属上级收稿；禁止写文件的任务由接收方在响应中交完整报告原文，由上级记入工单或保存原样 verdict，派工说明收稿位置。完成通知（如 `worker_done`）只作通知并带报告位置；禁止写文件时在响应中回传完整报告原文。
- 宿主信号只触发收稿或决定，不作验收或授权，不等同于 Rope `ready` 或验收通过。派发后等待宿主原生信号，MUST_NOT 启动 Monitor、观察脚本或 sleep 轮询；用一次有界阻塞等待，超时不是失败也不是短轮询的理由。不在 Coordinator 会话里用短等待反复轮询长时间运行的审查或验证；通过宿主原生完成信号或 Orchestrator 收一次结果。
- 收到完成信号后一次收稿对账：读报告、记 task/dispatch 标识与路径，同一次对账 Required-evidence 并报 `errors: N | completed: M/T`（分母 T 见 `rope-go` 的 `references/execution-rules.md` Return Gate reconciliation & Defense Budget），缺项直接打回，不拆成收稿与 Return Gate 两轮，不再做第二轮等待或读取。
- WHEN 中断、信号终止、超时或宿主响应丢失 THEN 按 `role-kit-config.md#report-collection` 三档回执记 `unknown`，有副作用的动作查清前不重跑。

## Delivery confirmation and status checks

- 首次和恢复派发后，先按本轮 task/dispatch 的接收端输入或执行证据确认一次送达；ready/reopened、终端回显、旧记录不算，不确定时记录未确认、不盲重发。随后在记录好 task/dispatch 标识和报告位置的前提下结束本轮等待宿主原生信号。
- WHEN 没有收到信号、状态不明或信号与报告不一致 THEN 手动启动的 Coordinator 按「手动启动与宿主编排」（`rope-dispatch`）的渲染配置命令与宿主 CLI 子命令 `--help` 查原生状态、输出和恢复入口；宿主派发的 worker 按注入的原生编排协议核实。先查紧凑的宿主 worker 状态、任务摘要和待问收件箱，摘要不足时再展开单个 worker 的原始输出；停在人工提示上的 worker 是健康等待，不是失败；失联不等于失败，恢复前核实残留进程和工作区。
- 派发、释放、发送或检查命令的响应丢失时：手动启动的 Coordinator 按宿主 CLI 帮助和原生状态/输出确认动作是否落地并幂等恢复；宿主派发的 worker 按注入协议确认；MUST_NOT 盲目重复动作。

## Resume and release

- 继续已结算 worker 或处理恢复时按 `{{dispatch.resumeCommand}}`；WHEN 宿主未提供恢复命令 THEN 不假装能续接原会话，按新派发处理并保留原记录。
- WHEN 宿主自动释放已结算 worker THEN 先查释放计划或终端状态，再决定是否提前释放或清除保留；释放结果未知时先核实再处理。
- WHEN 有效 checkpoint 后仍有验收路径 THEN 先走本 skill 的收稿与状态核实路径，再恢复；恢复仍无有效结果时记录执行问题并报 `blocked`。

## Canonical verdict ownership and Verifier trigger

- WHEN 需要验收证据且触发独立 Verifier THEN Verifier 直接把最终报告写到 coordinator 侧 `.rope/issues/<slug>/verdict-<candidateSha>.md`，Coordinator MUST_NOT 创建、复制、包裹、改写该文件，也不接受报告路径或 `evidence.verdictFile`。WHEN 只读派工或无法写该 canonical 路径 THEN 无 machine-bound 验收证据，Coordinator 报 `blocked`，不得代存或另供报告文件。路径绑定候选 SHA；`prepare` 只校验并绑定已存在文件字节，不合成元数据头，digest 不认证作者。
- WHEN 非主分支内部任务 THEN 仅在可疑、高风险、同类重复失败或证据争议时派独立 Verifier；主分支交付仍走 `delivery-gate.mjs` 独立验收，不绕过。Verifier 席位选择见 `/rope-dispatch`；交付门禁见 `/rope-deliver`。

完整契约见 `rope-init` 的 [role-kit-config.md](../rope-init/references/role-kit-config.md#report-collection) 与 `rope-go` 的 [execution-rules.md](../rope-go/references/execution-rules.md#return-gate-reconciliation-and-defense-budget)。
