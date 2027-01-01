---
name: rope-deliver
description: Runs the Rope main-branch delivery gate for a verified candidate (local merge, push, publish, and intent recovery). Use before any main-branch delivery action.
---

# Rope Deliver

Trigger: WHEN Coordinator performs main-branch delivery (local merge, push, publish), or resolves an unresolved delivery intent, THEN follow this skill in full. Feature branches do not use this gate; Orchestrator, Executor, and Verifier do not execute main-branch delivery. Exact flags, blocking labels, evidence fields, and recovery schemas are in `rope-init` [role-kit-config.md](../rope-init/references/role-kit-config.md#delivery-gate) and `rope-go` [execution-rules.md](../rope-go/references/execution-rules.md) Delivery gate; read them before running any command.

## Preconditions

- 主分支交付只在 coordinator 目标检出经 `.rope/scripts/delivery-gate.mjs` 执行，每个动作/候选只调用一次 gate。
- WHEN push/publish THEN 取得用户同意（可提前授权）并写入对应 `action` 的 `.rope/issues/<slug>/approval.json`；本地 merge 不读 approval，不再要求 `--approval`/`--issue`。
- 独立 Verifier 对精确候选 SHA 的验收已就绪；canonical `verdict-<candidateSha>.md` 由 Verifier 直接写入并向宿主结算，Coordinator 不创建、复制、包裹、改写，也不接受报告路径或 `evidence.verdictFile`。
- 最终验证与落地串行（verify-on-deck）：候选排在 ready 队列首位并拿到交付同意后，先 rebase 到当前目标 HEAD，再验这个精确 SHA；PASS 后立即把该精确 SHA 传给 merge，再开始下一个候选，不提前验证等待中的候选。queue 等待、rebase、重验次数记入 issue 记录。
- 冻结 manifest 先跑 `preflight`，核对 coordinator 侧 manifest 证据、目标 HEAD/index/目标分支无已提交受保护 manifest；删除已跟踪 manifest 的迁移保留证据副本并复验，不删旧分支。

## Command sequence

1. `dry-run --repo <path>` — 只验配置和 manifest 形状（无 git 或检查）。
2. `preflight --coordinator <path> --issue <slug>` — 受保护路径与 manifest 冻结；任一 `.rope/issues/*/manifest.json` 提交在 HEAD/index、目标分支或候选即 `FAIL MANIFEST`。
3. `prepare --coordinator <path> --issue <slug> --candidate-sha <sha> --evidence <json>` — 校验候选、manifest、宿主已完成且成功的 `verifierReceipt`、canonical verdict 与可选授权；在精确候选 SHA 的临时分离 worktree 执行 `config.check` 并记录 `projectCheck`；只绑定已存在的 canonical verdict 字节与 `verdictSha256`，拒绝 `evidence.verdictFile` 与调用方提供的 check 结果。运行中、失败、停止、不明、`ok:false` 或缺失 `dispatch.verifyReceiptCommand` 一律具名拒绝，旧结论不能当新验收。
4. `merge --repo <target-worktree> --target-branch <branch> --candidate-sha <full-sha>`（或 `--coordinator`）— 本地落地只接受独立验收通过的完整 40/64 位 SHA；MUST_NOT 从 branch/tag/短 SHA/可变引用推导或降低验收；只做 `git merge --ff-only --no-overwrite-ignore`，不生成 merge commit；成功且最终 HEAD 恰好等于候选 SHA 时才打印 `MERGED <branch> <old> -> <candidate>`。或 `push` / `publish`：仅配置的主分支，当前 HEAD 重新具备独立 Verifier canonical PASS verdict、dispatch/evidence 与宿主 receipt/席位绑定、冻结 manifest 和目标仓库/config/证据绑定；旧 SHA 或父 SHA 的验收不复用，任一验收失败在创建 intent、消费一次性 override、写 receipt 或外部副作用前具名拒绝。
5. 未知结果恢复：`record-receipt --file <issueDir>/receipt-<action>-<sha>.json --payload-file <json>` 或 `release-intent --coordinator <path> --issue <slug> --intent <intent-...json> --evidence-file <json>`；旧合并遗留的 pending `intent-merge-*.json` 仍由这两条命令恢复，新 merge 不产生本地账本。

## Operating boundary

- 只读具名 PASS/FAIL 摘要和退出码；正常流程不读 gate 源码，不手工复算 manifest/审批哈希或 dirty-tree/diff 检查；仅在写证据或具名 FAIL 需要判断时打开证据文件。
- WHEN 任一工单 manifest 被提交在 HEAD/index/目标分支/候选、漏接或改动 config/manifest/check 脚本、审批/验收/绑定失败 THEN 由 coordinator 侧 gate 具名发现并阻断，失败后不继续动作；push/publish 在创建 intent、消费一次性 override、写 receipt 或外部动作前重新运行完整门禁。
- MUST_NOT 用短等待反复轮询长时间运行的审查或验证；通过宿主原生完成信号或 Orchestrator 收一次结果，原生信号仍只触发收稿或决定。
- 这些文件是 coordinator 侧本地产物，gate 核对路径、候选/manifest/handle 事实、宿主完成/席位记录和 digest 完整性，不能认证作者，也不能阻止有意写该路径的 Coordinator；更强机器证明需另行批准的宿主 attestation 或签名产物契约。脚本不防有意绕行。
