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

## One-shot CLI verification transport real E2E (2026-12-30)

- Baseline SHA: `af3ebd751b7921d62332523b02708eff19727b29`; 前序实现候选：`984c431086ac79b6a51cf93f16d3463c99506d2a` / `30a187ca1eecafad080634f147d61b75529e572b`。
- 本轮实现提交（被测对象）：`ea347b500bed74c563f83561adefb67e107c5414`。证据提交仅新增/更新 `experiments/orca-dispatch-seats/` 下证据、README 与固定输入，不修改运行时脚本、测试、文档或固定配置；父工单只读未改。被测实现文件 SHA-256：`skills/rope-go/scripts/dispatch-seat.mjs` = `479302b26e034167d76821e0f1349edd7a7446fc48b22942b24049913f27d62d`，`skills/rope-go/scripts/delivery-gate.mjs` = `5941f2175701a1b3b8939d5233eccd6cbbf9c72c7bc90594694f0727e0136f03`，`skills/rope-init/scripts/install-roles.mjs` = `1c836051d9ee3f772f5ea981b09c2b064bce80e051bfc7012b50f68ab07befb9`，`tests/cli-transport.test.mjs` = `90bd5e075ca0a2f3e42007527a188dd1dcf06cde19835f00b142313d6dbcbc25`，`tests/dispatch-seat.test.mjs` = `f797fc404372a0fce332d90d6032fece833247e26da1bc56bafcb5883dc190d4`。既有 `experiments/e234-parallel-speedup/results/baseline.json` 仅刷新 `delivery-gate.mjs` 摘要行（`5941f2175701`）。
- Environment: macOS, Node `v26.15.1`, `/opt/homebrew/bin/codebuddy` v2.192.0, `/opt/homebrew/bin/mcode` v0.8.9, 零第三方依赖。

### Fixed input and isolated closure

- 固定输入：`experiments/orca-dispatch-seats/config-cli-instance.json`（sha256 `2ef061fda94a288b59367fd36462ba33212530fd468593bcdc2ac7d853f5740d`）。
  - 四级验证顺序：`codebuddy/hy4.1-flash`（transport `codebuddy-cli`）→ `codebuddy/hy4.1-flash-paid`（`codebuddy-cli`）→ `mcode/minimax/MiniMax-M3.1-Flash`（`mcode-cli`）→ `pi/magpie/group/verifier`（无 transport，原生路径）。
  - 执行者：推理 `pi/magpie/group/executor` high；文本 `codebuddy/hy4.1-flash-paid` medium（属 `hy`）。
  - 家族仅声明 `hy`（两个 CodeBuddy 席）与 `minimax`（mcode 席）；不使用 Pi family。推理执行者与四个验证候选的异构资格全部通过显式 `heterogeneity.pairs` 声明，输出标记 `source=pairs, configuredPair=true`（仅为配置配对，不代表已核验底层模型家族）。
  - `codebuddy-cli`：`codebuddy -p --model {model} --effort {thinking} --output-format json --no-session-persistence --max-turns 1 --tools "" {spec}`；capability `codebuddy --help` 校验边界匹配 `--model --effort {model} {thinking}`；receipt `resultSelector={type:result}`、`successSelector={subtype:success,is_error:false}`、`failureSelector={is_error:true}`、`effectiveSeat.model=providerData.requestModelId`、`sessionIdPath=session_id`、`resultPath=result`。
  - `mcode-cli`：`mcode exec --output-format json --model {model} --effort {thinking} --max-steps 1 --permission off --cwd {worktree} {spec}`；capability `mcode exec --help` 校验边界匹配 `--model --effort`；receipt `resultSelector={type:exec.result}`、`successSelector={status:succeeded}`、`failureSelector={status:failed}`、`effectiveSeat.model={join:[model.providerId,model.modelId],separator:"/"}`、`sessionIdPath=sessionId`、`resultPath=output`。
- 隔离项目：在 `/tmp/seat-cli-e2e-repo-ea347b5` 创建临时真实 Git 仓（初始提交 `4ff12f8`），把固定配置复制为 `<isolated-repo>/.rope/config.json`；执行 `node skills/rope-init/scripts/install-roles.mjs --target /tmp/seat-cli-e2e-repo-ea347b5`，输出 `Installed role kit ... (4 created, 0 preserved); .rope/scripts copied; AGENTS.md created.` 与 `初始化完成`；安装后的 `.rope/scripts/dispatch-seat.mjs` 与被测文件 SHA-256 均为 `479302b2...`。
- 隔离工作树：`git -C /tmp/seat-cli-e2e-repo-ea347b5 worktree add /tmp/seat-cli-e2e-wt-ea347b5 -b cli-e2e`；真实 Git common-dir 为 `/private/tmp/seat-cli-e2e-repo-ea347b5/.git`；状态落在 `<common-dir>/rope/dispatch-seat-state.json`，未写入候选仓、隔离仓或工作树 `.rope/`。最小 spec 文件为 `/tmp/seat-cli-e2e-minimal-spec.md`（内容 `Reply with exactly OK and nothing else.`）。
- 所有工具命令显式传入 `--repo /tmp/seat-cli-e2e-repo-ea347b5`、`--worktree path:/tmp/seat-cli-e2e-wt-ea347b5`（dispatch）、`--now 2026-12-30T16:00:00+08:00`（早于免费席恢复时间 `2026-12-30T17:57:53+08:00`）。

### Text executor: normalized real receipt → mcode selected and dispatched

- `receipts/codebuddy-paid-medium.stdout.json` 为本轮用作文本执行者凭证来源的真实探针原始 stdout（`session_id: 01a2c616-6556-7d85-88fd-56db124c4cee`，`providerData.requestModelId: hy4.1-flash-paid`）；归一化 `receipts/executor-evidence.json` 为 `{seat:{host:codebuddy,model:hy4.1-flash-paid,thinking:medium}, source:host-receipt, sourceId:01a2c616-6556-7d85-88fd-56db124c4cee, sourceType:cli-one-shot-receipt}`，未自造凭据。
- 预览（在免费席 timed 记录前运行，保留候选 0 的家族比较）：

```
node /tmp/seat-cli-e2e-repo-ea347b5/.rope/scripts/dispatch-seat.mjs preview --repo /tmp/seat-cli-e2e-repo-ea347b5 --role verifier --for-role executorText --executor-receipt <candidate>/experiments/orca-dispatch-seats/receipts/executor-evidence.json --now 2026-12-30T16:00:00+08:00 --json
# status=selected; candidate0 codebuddy/hy4.1-flash skipped same-family (source=families); candidate1 codebuddy/hy4.1-flash-paid skipped same-family (source=same-identity); candidate2 mcode/minimax/MiniMax-M3.1-Flash selected details.kind=heterogeneous source=families; candidate3 native Pi not reached
```

- 工具输出：`receipts/preview-text.json`。
- 真实 dispatch：

```
node /tmp/seat-cli-e2e-repo-ea347b5/.rope/scripts/dispatch-seat.mjs dispatch --repo /tmp/seat-cli-e2e-repo-ea347b5 --role verifier --for-role executorText --executor-receipt <candidate>/experiments/orca-dispatch-seats/receipts/executor-evidence.json --worktree path:/tmp/seat-cli-e2e-wt-ea347b5 --spec-file /tmp/seat-cli-e2e-minimal-spec.md --now 2026-12-30T16:00:00+08:00 --json
# exit 0; ok=true status=completed reason=completed; selected=mcode/minimax/MiniMax-M3.1-Flash medium transport=mcode-cli
# receipt.effective={model:"minimax/MiniMax-M3.1-Flash"}; evidence.model.path={join:[model.providerId,model.modelId],separator:"/"}; observed=minimax/MiniMax-M3.1-Flash
# receipt.sessionId=mvs_f9a97c888a2749a7997f8194a0372af4; receipt.result=OK; process.command=mcode pid=35591 exitStatus=0 cwd=/tmp/seat-cli-e2e-wt-ea347b5
```

- 工具输出：`receipts/dispatch-mcode.json`；原始 CLI stdout：`receipts/mcode-dispatch.stdout.json`（`sessionId: mvs_f9a97c888a2749a7997f8194a0372af4`，`model.providerId: minimax`，`model.modelId: MiniMax-M3.1-Flash`，`output: OK`，与工具投影一致；capture 记录 `childPid: 35592`）。未落到 Pi 候选。

### Free seat real 429 evidence and manual timed record

- 真实免费席调用（隔离工作树内新进程）：

```
cd /tmp/seat-cli-e2e-wt-ea347b5 && /opt/homebrew/bin/codebuddy -p --model hy4.1-flash --effort medium --output-format json --no-session-persistence --max-turns 1 --tools "" "Reply with exactly OK and nothing else."
# exit 0; stdout 0 bytes; stderr: 429 您的使用量已超出频率限制，将在 2026-12-30 17:57:53 UTC+8 重置，您也可以切换其他模型继续使用。 (01a2c643118d726683ab419e25f3bbe0/01a2c643-07f5-7c16-89de-bbecd19f62fb)
```

- 原始 stdout/stderr：`receipts/free-429.stdout.txt`（0 B）、`receipts/free-429.stderr.txt`。按契约该非结构化 stderr 不自动推断用量冻结、不自动递补；使用显式手工记录：

```
node /tmp/seat-cli-e2e-repo-ea347b5/.rope/scripts/dispatch-seat.mjs record --repo /tmp/seat-cli-e2e-repo-ea347b5 --seat codebuddy/hy4.1-flash --category timed --reason 'observed 429 rate limit reset window' --diagnostics '<real 429 stderr above>' --source-id 01a2c643-07f5-7c16-89de-bbecd19f62fb --recover-at 2026-12-30T17:57:53+08:00 --now 2026-12-30T16:00:00+08:00 --json
# exit 0; event.id=evt_b92fd31c-c8eb-4c9c-977f-8092c9edbba4; seat=codebuddy/hy4.1-flash; category=timed; recordedAt=2026-12-30T16:00:00+08:00; recoverAt=2026-12-30T17:57:53+08:00; sourceId=01a2c643-07f5-7c16-89de-bbecd19f62fb
```

- 工具输出：`receipts/record-free-timed.json`。

### Reasoning executor: real Orca executor receipt → paid CodeBuddy dispatch twice with fresh sessions

- Executor 席位凭证取自本轮真实 Executor dispatch `ctx_34d77cb0eab3` / task `task_c0690f94307d`：`orca orchestration worker-show --dispatch ctx_34d77cb0eab3 --json --full`，requested/effective 均为 `pi/magpie/group/executor` high，dispatch status `dispatched`、worker state `ready`（可核验）；保存为 `receipts/executor-seat-evidence.json`。
- 预览：

```
node /tmp/seat-cli-e2e-repo-ea347b5/.rope/scripts/dispatch-seat.mjs preview --repo /tmp/seat-cli-e2e-repo-ea347b5 --role verifier --for-role executor --executor-receipt <candidate>/experiments/orca-dispatch-seats/receipts/executor-seat-evidence.json --now 2026-12-30T16:00:00+08:00 --json
# status=selected; candidate0 codebuddy/hy4.1-flash skipped timed-unavailable (failureEventId=evt_b92fd31c-c8eb-4c9c-977f-8092c9edbba4, recoverAt=2026-12-30T17:57:53+08:00)
# candidate1 codebuddy/hy4.1-flash-paid medium selected; details.kind=heterogeneous source=pairs configuredPair=true
```

- 工具输出：`receipts/preview-reasoning.json`。
- 真实 dispatch（两次独立调用，固定相同 `--now`，每次新进程/新会话）：

```
node /tmp/seat-cli-e2e-repo-ea347b5/.rope/scripts/dispatch-seat.mjs dispatch --repo /tmp/seat-cli-e2e-repo-ea347b5 --role verifier --for-role executor --executor-receipt <candidate>/experiments/orca-dispatch-seats/receipts/executor-seat-evidence.json --worktree path:/tmp/seat-cli-e2e-wt-ea347b5 --spec-file /tmp/seat-cli-e2e-minimal-spec.md --now 2026-12-30T16:00:00+08:00 --json
# run 1: exit 0; status=completed; selected=codebuddy/hy4.1-flash-paid medium transport=codebuddy-cli
#   receipt.effective={model:"hy4.1-flash-paid"}; evidence.model.path=providerData.requestModelId observed=hy4.1-flash-paid
#   sessionId=01a2c643-ee8c-7536-a775-136732bb179d; result=OK; process.command=codebuddy pid=50471 exitStatus=0 cwd=/tmp/seat-cli-e2e-wt-ea347b5
# run 2: exit 0; same seat/effective/result; sessionId=01a2c644-0ae9-7574-a316-9931fbc1b96c; pid=51868
```

- 工具输出：`receipts/dispatch-codebuddy-paid-1.json`、`receipts/dispatch-codebuddy-paid-2.json`。原始 CodeBuddy stdout：`receipts/codebuddy-paid-dispatch1.stdout.json`、`receipts/codebuddy-paid-dispatch2.stdout.json`，分别含 `session_id: 01a2c643-ee8c-7536-a775-136732bb179d` / `01a2c644-0ae9-7574-a316-9931fbc1b96c` 与 `providerData.requestModelId: hy4.1-flash-paid`，与工具投影一致；两次会话 id 不同、CLI 进程不同（capture childPid `50473` / `51890`）。未落到 Pi 候选。
- 原始 stdout 采集方式：不改变固定配置中的 `command: codebuddy|mcode`，工具调用时仅在 `PATH` 前置 `/tmp/seat-cli-capture-bin`，其中透明 wrapper 调用真实 `/opt/homebrew/bin/codebuddy` 或 `/opt/homebrew/bin/mcode`，记录参数/cwd/pid/原始 stdout+stderr 后原样转发输出与退出码；`receipts/capture-invocations.json` 记录每次 capability/launch capture 的 wrapperPid/childPid/args/cwd/exitStatus/stdoutFile/stdoutSha256。真实回执均来自实际 CLI 运行，无模拟或旧候选冒充。

### Tests and evidence file hashes

```
node --test tests/cli-transport.test.mjs
# 14 tests / 14 pass / 0 fail

node --test tests/*.test.mjs
# 189 tests / 189 pass / 0 fail (existing 175 + 14 new)
```

| File | SHA-256 |
| --- | --- |
| `skills/rope-go/scripts/dispatch-seat.mjs` | `479302b26e034167d76821e0f1349edd7a7446fc48b22942b24049913f27d62d` |
| `skills/rope-go/scripts/delivery-gate.mjs` | `5941f2175701a1b3b8939d5233eccd6cbbf9c72c7bc90594694f0727e0136f03` |
| `skills/rope-init/scripts/install-roles.mjs` | `1c836051d9ee3f772f5ea981b09c2b064bce80e051bfc7012b50f68ab07befb9` |
| `tests/cli-transport.test.mjs` | `90bd5e075ca0a2f3e42007527a188dd1dcf06cde19835f00b142313d6dbcbc25` |
| `experiments/orca-dispatch-seats/config-cli-instance.json` | `2ef061fda94a288b59367fd36462ba33212530fd468593bcdc2ac7d853f5740d` |
| `receipts/executor-seat-evidence.json` | `536cc76d4e0e4af942b92caa6c9837bc99bb52c23c614250a2b9c807fb1df5d2` |
| `receipts/executor-evidence.json` | `91b95ec47a9286c4c49359f0a7baf717efbec4b7af3e383dd81474d6cde0b6e3` |
| `receipts/codebuddy-paid-medium.stdout.json` | `cb31cdfc3cfc81769cd2230ba31da66088e0dbc1e32f8f5f86e58b7e8af8c9c0` |
| `receipts/free-429.stderr.txt` | `358154f36ad7e0dd32df4b08258ae008fbe8f0a025f8d703d09ed2ea0f9b55ed` |
| `receipts/free-429.stdout.txt` | `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855` |
| `receipts/record-free-timed.json` | `1087f1faf9e87e7e52855974e7b898e1fece23ba4bd1b4daa008ec5b8bebdac4` |
| `receipts/preview-text.json` | `5949053f19ad3aac4997284d15415d3e5e2fd3f6afcba7f4ecc3b88911381d54` |
| `receipts/preview-reasoning.json` | `e742527372a3af1067da23dbc2c553f10b9a21d47a26cf3fe2c26824e8f4d549` |
| `receipts/dispatch-mcode.json` | `c142ff5d82bdec3c1cb83239ed57c981c1bc9a7301cf65a634cafba0f599d44a` |
| `receipts/dispatch-codebuddy-paid-1.json` | `47d1044f7cf11cb6fa083af2171745e79870b2ed2cb4f0bf2044b88797882339` |
| `receipts/dispatch-codebuddy-paid-2.json` | `678c5f2ad3014a2faca97d13ff54c12bc4217f39dd0db789027e18f295521327` |
| `receipts/mcode-dispatch.stdout.json` | `11f3f43b8726681c7ddf61dae0068b907d41d5385aa50e5aeafc9d5acfd75c02` |
| `receipts/codebuddy-paid-dispatch1.stdout.json` | `90a581df7023d5fa9da791f80d509c0b434102f20cc56c221c0ccde3ebbdfc31` |
| `receipts/codebuddy-paid-dispatch2.stdout.json` | `73b7f09b16610ad7d5c056b439baab57ea7598e1f0abdd5676756c82940e70c1` |
| `receipts/capture-invocations.json` | `df07f0d4508af3837edb58abe025ce36a5dff13f9d3b89a86a6e03444d114cb5` |

独立验收结论由 Orchestrator/Coordinator 后续按精确候选提交记录；本文件仅记录被测实现提交 `ea347b5...` 上的真实 E2E 证据。
