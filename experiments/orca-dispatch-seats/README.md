# Orca Dispatch Seats — Slice 1 Experiment Record

- Baseline SHA: `af3ebd751b7921d62332523b02708eff19727b29`
- 实现候选提交：`984c431086ac79b6a51cf93f16d3463c99506d2a`（实现、测试、配置/安装/文档）。后续仅记录本实验证据的提交不修改运行时脚本、测试或配置；被测文件 SHA-256：`skills/rope-go/scripts/dispatch-seat.mjs` = `670f7b06b86d2b34220d3f35d8a4074210e0247c22902c54946db20f5ae57bc2`，`skills/rope-init/scripts/install-roles.mjs` = `1c836051d9ee3f772f5ea981b09c2b064bce80e051bfc7012b50f68ab07befb9`，`skills/rope-go/scripts/delivery-gate.mjs` = `be88729997610d80b8f40934e333c9c183fdd956a8823e563d7f3cf15fc8b35f`，`tests/dispatch-seat.test.mjs` = `f797fc404372a0fce332d90d6032fece833247e26da1bc56bafcb5883dc190d4`。
- Environment: local Node `v26.15.1`, macOS, zero package dependencies. 模拟宿主传输用临时 `PATH` 中的 fake `orca`（记录参数并输出结构化回执）；另有下方隔离真机回执，来自真实本机 Orca 的原生任务。
- 既有 `experiments/e234-parallel-speedup/results/baseline.json` 仅刷新了 `delivery-gate.mjs` 的摘要行以匹配本切片对共享校验函数的修改，未改其他基线内容。

## Fixed input configurations

- `config-alpha.json`: two executor identities (`pi/vendor/reasoning-alpha`, `cb/vendor/text-alpha`), ordered verifier fallback with a same-family first seat, a cross-family second seat, and a third seat; `families` cover all seats, no explicit pairs.
- `config-beta.json`: non-default host/model names (`codex/acme/beta-exec`, `claude/acme/beta-text`, `gemini/acme/beta-ver-other`); executor `codex/acme/beta-exec` and verifier `claude/acme/beta-ver-shared` are explicitly paired in `heterogeneity.pairs` while belonging to different/unknown families; verifier fallback includes a second different-family seat. Tests also exercise unknown-family blocking when the text executor has no family/pair relationship to the first verifier candidate.

## Commands and observed results

All commands were executed from the candidate worktree with zero third-party dependencies.

```
node --test tests/dispatch-seat.test.mjs
# 20 tests / 20 pass / 0 fail

node --test tests/*.test.mjs
# 175 tests / 175 pass / 0 fail
```

Coverage recorded by `tests/dispatch-seat.test.mjs`:

- M1: fresh/existing install distributes `.rope/scripts/dispatch-seat.mjs` byte-for-byte with executable bit; config/custom fields/roles preserved across reruns; invalid `heterogeneity` rejected by installer and `delivery-gate.mjs` dry-run with named `config.heterogeneity...` paths; legacy config without `heterogeneity` valid; docs/config example collect families/pairs and ordered seats without baked defaults.
- M2: alpha/beta virtual projects select different fixed seats and different verifier candidates for `executor` vs `executorText`; same-family consecutive skips; explicit configured pair selection with configured-pair labeling; unknown-family blocks at that candidate without skipping ahead; unknown/mismatched executor receipt blocks; exhaustion; timed/usage/mechanism skip/recovery; slash-bearing model parse and `{host,model}` identity comparison; `--host/--model` manual path.
- M3: fixed clock timed record/history/expiry/recovery; usage/mechanism persistence and explicit unfreeze linking failure event id; no state write on missing/invalid explicit fields and no inference from timeout/429/free text/launch failure; shared-mechanism and unattributable stop markers with native recovery identifiers and no state change; three concurrent independent `record` processes serialize without loss; corrupt state names its path and is not overwritten.
- M4: isolated Git repository E2E with two worktrees sharing `<git-common-dir>/rope/dispatch-seat-state.json`; a second project with the same seat configuration remains isolated; state is not written under worktree `.rope/`.
- M5: fake `orca` capability evidence missing/unsupported/effortsKnown false blocks before worker-start; dispatch appends selected `--agent/--model/--effort`, worktree, spec file, `--json --full`, optional `--task-title`; verifies `startOptions.launch.requested/effective` plus runtime fields; seat mismatch, requested/effective mismatch, missing launch, outcome unknown, no JSON, residual/live terminal failure stop with native recovery identifiers; explicit failure at structured seat-unavailable stage with no live resource only falls back to next ordered verifier candidate and exhausts when all fail; isolated installed-tool E2E with simulated receipts.
- M6: dispatch rejects `--terminal`, `--retry-of`, `--retry-request`, `--for`, `--reply`, `--reply-to`, `--message-id`, `--existing-window`, `--window`, `--item`, and unknown options before any transport/capability query, with native-entry guidance; preview/history are read-only and invoke no host transport.

## Isolated/real host boundary

- Simulated host receipts: isolated E2E above and `tests/dispatch-seat.test.mjs` M5 use fake `orca` on `PATH`; they prove parsing, argument forwarding, capability gating, fallback, and stop/recovery behavior only.
- Real host receipts: recorded below under `receipts/` from an isolated real Orca worktree and real workers; all IDs, terminal handles, active model/effort, and worker outputs were captured from actual host responses.

## Real host receipts (2026-12-30)

固定输入 `config-real.json`：executor=`pi/magpie/group/executor` effort high，verifier=`pi/magpie/group/verifier` effort high，显式 `heterogeneity.pairs` 配对两个不同 Pi 路由组（标注为配置配对而非已核验底层家族）；临时隔离 Git 项目 `/tmp/seat-real-project`，隔离 Orca worktree `/Users/svan/orca/workspaces/role-rope/seat-selection-e2e`。

真实宿主能力证据：

```
orca agent installed --json
# agents installed: codebuddy, codex, opencode2, minimax-code, pi
orca agent models --agent pi --worktree current --json
# magpie/group/verifier efforts: low, high, max; installed=true
```

实际 executor 席位凭证取自已完成的真实 Executor dispatch `ctx_156be3c59158`/`task_b22a393bce2e`（`orca orchestration worker-show --dispatch ctx_156be3c59158 --json --full`，requested/effective 均为 `pi/magpie/group/executor` effort high，状态 completed/succeeded；见 `receipts/executor-seat-evidence.json`）。

验证者预览与真实新建派工：

```
node skills/rope-go/scripts/dispatch-seat.mjs preview --repo /tmp/seat-real-project --role verifier --for-role executor --executor-receipt <executor receipt> --now 2026-12-30T08:11:01.564Z --json
# status=selected, reason=available, selected=pi/magpie/group/verifier high, details.kind=heterogeneous source=pairs configuredPair=true
node skills/rope-go/scripts/dispatch-seat.mjs dispatch --repo /tmp/seat-real-project --role verifier --for-role executor --executor-receipt <executor receipt> --worktree path:/Users/svan/orca/workspaces/role-rope/seat-selection-e2e --spec-file /tmp/seat-real-spec1.md --title 'Real dispatch seat receipt probe' --json
# status=started; capability hostInstalled=true, supportedEfforts=[low,high,max]
# appended args: --agent pi --model magpie/group/verifier --effort high --worktree path:... --spec-file ... --json --full --task-title ...
```

- 真机启动回执：dispatch `ctx_8b9e97684f8a`，task `task_375f4da5355f`，worker 新建 terminal `structworker_9d0f333e-96ce-46f4-98bc-436d6884e921`；`startOptions.launch.requested` 与 `effective` 均为 `{agent: pi, model: magpie/group/verifier, effort: high}`（见 `receipts/verifier-dispatch.json`、`receipts/worker1-show.json`）。
- 原生回复与会话持续：worker 经 `orca orchestration ask` 发出问题 `msg_dd8d5d53cd03`，Orchestrator 用原生 `orca orchestration reply --id msg_dd8d5d53cd03 --body OK` 回复（回执 `msg_4f8894285554`），worker 在同一个 `ORCA_TERMINAL_HANDLE=structworker_9d0f333e-96ce-46f4-98bc-436d6884e921` 收到回复并完成（worker_done `msg_37c0dd728d74`）。工作区与 terminal 未变（见 `receipts/native-reply.json`）。
- 原生既有窗口重新派工：从普通 Orca 终端执行原生 `orca orchestration worker-start --terminal structworker_9d0f333e-96ce-46f4-98bc-436d6884e921 --spec-file /tmp/seat-real-spec2.md --task-title 'Real native existing-window redispatch probe' --json --full`（无 `--worktree`、`--model`、`--effort`）。回执 `ctx_6f5e80db5481` / task `task_4f80fcbdf118` / run `run_ee52e864dd2e`，`effects` 显示 terminal `structworker_9d0f333e-96ce-46f4-98bc-436d6884e921` action=reused，`startOptions.launch.effective` 仍为 `{pi, magpie/group/verifier, high}`（effectiveSource=session）；worker 读回同一 `ORCA_TERMINAL_HANDLE` 与既有会话历史后完成（worker_done `msg_e60d3e2eed15`；见 `receipts/native-redispatch.json`、`receipts/redispatch-show.json`、`receipts/native-reply.json`）。
- 原生边界观察：Orca 拒绝嵌套 worker 调用 `worker-start --terminal`（`A worker starts helpers in a new agent on this host; omit --on and --terminal`）；也拒绝 `--terminal` 与 `--model/--effort` 同时使用（`--model and --effort cannot be applied when reusing an existing terminal`，见 `receipts/native-redispatch-attempt2-error.json`）。因此本工具的 `dispatch` 新建入口拒绝此类参数并指向原生入口，而既有窗口重新派工由宿主原生入口保留原有 terminal ID 与会话继续语义。
