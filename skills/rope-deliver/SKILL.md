---
name: rope-deliver
description: Runs the Rope main-branch local merge gate for a verified candidate. Use before any main-branch local merge.
---

# Rope Deliver

Trigger: WHEN Coordinator performs a main-branch local merge, THEN follow this skill in full. Feature branches do not use this gate; Orchestrator, Executor, and Verifier do not execute main-branch delivery. Exact flags, blocking labels, and evidence fields are in `rope-init` [role-kit-config.md](../rope-init/references/role-kit-config.md#delivery-gate) and `rope-go` [execution-rules.md](../rope-go/references/execution-rules.md) Delivery gate; read them before running any command.

## Preconditions

- 主分支交付只在 coordinator 目标检出经 `.rope/scripts/delivery-gate.mjs` 执行，每个动作/候选只调用一次 gate。
- 本地 merge 不读 approval，不再要求 `--approval`/`--issue`；`prepare` 的授权证据只写 `approval-merge.json`。
- 独立 Verifier 审查候选差异、工单验收项和已有证据，有疑点时只做针对性检查。项目全量检查由 `prepare` 在候选 SHA 上运行一次，Verifier 不重复执行 `config.check`。
- Verifier 直接写入 `verdict-<candidateSha>.md` 并向宿主结算。明确的结论行可放在报告任意位置，标题和正文自由排布。Coordinator 不代写或改写报告，不接受报告路径或 `evidence.verdictFile`。
- 拿到交付同意后，先核对各目标分支能否快进到候选，再验收精确 SHA。多条目标分支都能快进到同一 SHA 时，共用该候选的验收和 `prepare` 结果，逐条执行 `merge`。目标变化需要生成新候选时，重新验收新的 SHA。按候选串行交付，并在工单记录排队、rebase 和重验次数。
- 先跑 `preflight` 作为唯一预检，核对配置、受保护路径与 coordinator 侧 manifest 证据、目标 HEAD/index/目标分支无已提交受保护 manifest；删除已跟踪 manifest 的迁移保留证据副本并复验，不删旧分支。工单包不冻结，验收核对 criteria 与候选，形式修正不触发重冻。

## Command sequence

1. `preflight --coordinator <path> [--issue <slug>]` — 唯一预检：配置、受保护路径，带 `--issue` 时核对 coordinator 侧 manifest，不冻结哈希；任一 `.rope/issues/*/manifest.json` 提交在 HEAD/index、目标分支或候选即 `FAIL MANIFEST`。
2. `prepare --coordinator <path> --issue <slug> --candidate-sha <sha> --evidence <json>` — 校验候选、manifest/criteria blob、evidence 必填项存在与 canonical verdict 结论语法及可选授权；在精确候选 SHA 的临时分离 worktree 执行 `config.check` 并记录 `projectCheck`；只绑定已存在的 canonical verdict 字节与 `verdictSha256`，拒绝 `evidence.verdictFile` 与调用方提供的 check 结果。不再查宿主 dispatch 记录，验收证据以 verdict 文件与候选 SHA 绑定为准；填错的 evidence 字段报错重填。
3. `merge --repo <target-worktree> --target-branch <branch> --candidate-sha <full-sha>`（或 `--coordinator`）— 本地落地只接受独立验收通过的完整 40/64 位 SHA；MUST_NOT 从 branch/tag/短 SHA/可变引用推导或降低验收；只做 `git merge --ff-only --no-overwrite-ignore`，不生成 merge commit；成功且最终 HEAD 恰好等于候选 SHA 时才打印 `MERGED <branch> <old> -> <candidate>`。

## Operating boundary

- 只读具名 PASS/FAIL 摘要和退出码；正常流程不读 gate 源码，不手工复算 manifest/审批哈希或 dirty-tree/diff 检查；仅在写证据或具名 FAIL 需要判断时打开证据文件。
- WHEN 任一工单 manifest 被提交在 HEAD/index/目标分支/候选、config/manifest 校验失败、授权/验收/绑定失败 THEN 由 coordinator 侧 gate 具名发现并阻断，失败后不继续动作。
- MUST_NOT 用短等待反复轮询长时间运行的审查或验证；通过宿主原生完成信号或 Orchestrator 收一次结果，原生信号仍只触发收稿或决定。
- 这些文件是 coordinator 侧本地产物，gate 核对路径、候选/manifest 事实和 digest 完整性，不能认证作者，也不能阻止有意写该路径的 Coordinator；更强机器证明需另行批准的宿主 attestation 或签名产物契约。脚本不防有意绕行。
