# 真实候选本地合并生产入口测量记录（local-merge-production）

本记录为脱敏、精简、可复核摘要；原始内部报告与日志不入库。

## 版本与脚本身份

| 项目 | 值 |
|---|---|
| 实验日期（本地时区） | 2026-12-29 旧基线；2026-12-30 新入口候选 |
| 真实基线/目标提交 | `6a6fbddf782d9ed247f1e165d8630a7f8aab9602` |
| 回放真实候选提交 | `166cff8d2e36802f99e9d3af0607f6729225fcdf`（`role-rope` 真实历史提交） |
| 旧生产入口 | `166cff8d` 内 `skills/rope-go/scripts/delivery-gate.mjs`，SHA-256 `0dc975f23597af8b7657655c8838f1bd8de4585c31fae86787cacd4addd7e3fd` |
| 新入口实现候选 | `65eea2b0ad0feaa74919b802c3ea8e14d9d66b3d`（祖先链 `6a6fbddf` → `166cff8d` → `ca6438e` → `65eea2b`） |
| 新入口被测脚本 | `skills/rope-go/scripts/delivery-gate.mjs`，SHA-256 `6443ddb049fb995a4c96ccb1876ab79733fd6c32ba486d948c1eaafbb143d806`，`176267` 字节；Git blob SHA-1 `27acea82240d22ce084b74f30e13e9409e60172d` |

- 本记录提交只新增本文件，不修改被测脚本、实现或测试；脚本字节仍绑定上述 `65eea2b` 与 SHA-256 `6443ddb0…143d806`。
- 内部候选稿把 `34dc33871a48bdd0697b31256b990c578a18f959` 记作 sha256；该值实为同一脚本字节的 SHA-1，记录按实际 `sha256sum` 使用 64 位 SHA-256 值。
- 基线目标起点由隔离真实克隆产生，不是真实主检出：每次 `git clone --no-hardlinks <source-repo> "$RUN/role-rope"` 保留完整真实历史，仅在克隆内 `git checkout main` 并 `git reset --hard 6a6fbddf…`，确认干净。真实源仓、真实主检出、原管理与远程均未写入；未 push/publish。

## 环境、命令与计时口径

- 环境：Darwin arm64（旧基线系统 `27.2.0`，候选 `27.2.1`，小版本差异如实保留）、Node `v26.15.1`、npm `11.21.3`（旧基线记录）、git `2.54.0 (Apple Git-157)`；每次独立冷检出、无并发；固定 cwd/PATH，`unset GIT_CALL_LOG OLDPWD`；计时运行不使用 PATH wrapper，无额外 sleep、无 retry、无开发检查或合成回放。
- 共同准备（点击前，不计入入口墙钟）：克隆完整真实历史，把隔离克隆 `main` 置于 `6a6fbddf…`；旧路径另在隔离管理目录复制真实 config/evidence，并用 `prepare` 将真实独立验收证据/宿主回执重绑定到隔离克隆，生成本次 `approval-merge.json` 与 waiver（`prepare` 实测约 `0.178–0.431s`，不计入）。新路径无需 prepare/approval/evidence/config。
- 计时范围与对称性：两种入口均从开始执行 merge 计时，到 merge 完成、退出并执行最终 `branch`/`HEAD` 两条确认命令结束。
- 旧入口点击后顶层命令 3 条：1 条 `delivery-gate.mjs merge`（含完整旧本地门禁、真实 `npm run test:all` G5、ff merge、intent/receipt/resolution/check-cache 写入）+ 2 条 `git -C "$RUN/role-rope" rev-parse --abbrev-ref HEAD` / `rev-parse HEAD` 确认。命令形状：

```sh
TIMEFORMAT='%R'
{ time {
  node "$RUN/role-rope/skills/rope-go/scripts/delivery-gate.mjs" merge \
    --repo "$RUN/role-rope" --config "$MGMT/config.json" --evidence-root "$MGMT" \
    --issue rope-batch-performance \
    --candidate-sha 166cff8d2e36802f99e9d3af0607f6729225fcdf \
    --approval "$MGMT/.rope/issues/rope-batch-performance/approval-merge.json" \
    --waive G4 --reason '<本次已授权 G4 豁免理由>'
  FINAL_BRANCH=$(git -C "$RUN/role-rope" rev-parse --abbrev-ref HEAD)
  FINAL_SHA=$(git -C "$RUN/role-rope" rev-parse HEAD)
}; } 2> "$RUN/time.txt"
```

- 新入口点击后顶层命令同为 3 条（1 条 merge + 对称的 2 条最终确认，确认命令计入墙钟以对齐旧口径）。命令形状：

```sh
TIMEFORMAT='%R'
{ time {
  node "$ENTRY/skills/rope-go/scripts/delivery-gate.mjs" merge \
    --repo "$RUN/role-rope" --target-branch main \
    --candidate-sha 166cff8d2e36802f99e9d3af0607f6729225fcdf
  FINAL_BRANCH=$(git -C "$RUN/role-rope" rev-parse --abbrev-ref HEAD)
  FINAL_SHA=$(git -C "$RUN/role-rope" rev-parse HEAD)
}; } 2> "$RUN/time.txt"
```

- 人工确认次数：两路径点击前均有 1 次授权/发起，点击后执行中的交互确认均为 0 次（预算 ≤1）；最终结果由上述两条确认命令自动核对。

## 每次结果、中位与差值

旧基线 3 次独立冷检出（无并发；每次都从干净 `main=6a6fbddf…` fast-forward 到 `main=166cff8d…`，全部门禁 PASS，exit 0，最终干净）：

| 次序 | elapsed | merge/确认 exit | 最终 branch / SHA | G5 |
|---|---:|---|---|---|
| 1 | `94.448s` | 0 / 0 | `main / 166cff8d…` | `npm run test:all` PASS，冷 cache miss |
| 2 | `94.921s` | 0 / 0 | `main / 166cff8d…` | 同上 |
| 3 | `110.426s` | 0 / 0 | `main / 166cff8d…` | 同上 |

旧基线汇总：min `94.448s`，median `94.921s`，mean `99.932s`，max `110.426s`；第 3 次偏高未 retry。

新入口候选 3 次独立冷检出（无并发；每次均从干净 `main=6a6fbddf…` fast-forward 到 `main=166cff8d…`，exit 0，最终干净，输出 `MERGED main 6a6fbddf… -> 166cff8d…`）：

| 次序 | elapsed | exit | 最终 branch / SHA | 最终 dirty |
|---|---:|---:|---|---:|
| 1 | `0.168s` | 0 | `main / 166cff8d…` | 0 |
| 2 | `0.177s` | 0 | `main / 166cff8d…` | 0 |
| 3 | `0.173s` | 0 | `main / 166cff8d…` | 0 |

新入口汇总：min `0.168s`，median `0.173s`，mean `0.173s`，max `0.177s`。中位比 `0.173 / 94.921 ≈ 0.0018`（约 1/549），但只适用于下述已分离的本地入口计时范围。

## 实际 Git 子调用与命令预算

- 新入口计数用非侵入 PATH wrapper 在独立冷检出运行（wrapper 开销不计入墙钟，结果同样 exit 0、最终 `main=166cff8d…`）：点击后 merge+最终确认共 **7 次** = **入口内 5 次**（`status --porcelain=v2` 预检、`rev-parse --verify <sha>^{commit}`、`merge-base --is-ancestor`、`merge --ff-only --no-overwrite-ignore`、`status --porcelain=v2` 终检）+ **入口外对称确认 2 次**（`rev-parse --abbrev-ref HEAD`、`rev-parse HEAD`）。另有点击前准备 `clone`/`checkout` 2 次，不计入点击后；npm/测试夹具子调用 0 次。
- 旧入口计数独立冷检出（相同准备与旧入口命令，含 wrapper 开销仅作计数不作墙钟）：合计 **10820 次** = 旧 gate 自身直接调用 **23 次** + 点击后最终确认 **2 次**（与新版对称）+ G5 内 `npm run test:all` 测试夹具 **10795 次**。
- 预算对照：旧入口顶层命令 3 条、点击后人工确认 0 次、墙钟中位 `94.921s`；新入口顶层命令 3 条（其中 1 条为操作员 merge）、点击后人工确认 0 次、墙钟中位 `0.173s`。两者均满足 ≤5 条命令、≤1 次人工确认；新入口满足 ≤10s，旧 → 新中位远超 10× 拉伸目标。

## 本地旧检查去留（逐项）

| 旧检查/产物 | 旧 merge 路径 | 新 merge 路径 | 去留依据与证据位置 |
|---|---|---|---|
| APPROVAL 真实审批 | 有 | **移除**（不接受 `--approval`，rejectedFlags 拒绝） | 独立验收/授权仍在 push/publish 保留；本地 merge 消费显式已验收 SHA |
| G1 独立 verdict PASS | 有 | **移除** | 验收在 merge 前独立完成并产出不可变候选 SHA；G1 仍在 prepare/push/publish |
| G2/G3 manifest/evidence 匹配 | 有 | **移除** | 本地 merge 不读 config/manifest/evidence；manifest/evidence 门禁保留在 prepare/push/publish |
| G4 保护路径授权/waiver | 有（旧基线按五文件范围授权命中） | **移除**（`--waive`/`--reason` 直接拒绝） | 旧基线 G4 是已授权豁免命中，不属生产事故；push/publish 的保护路径门禁保留 |
| H1 宿主 verifier handle | 有 | **移除** | 宿主独立验收回执绑定保留在 prepare/push/publish 验收入口 |
| MANIFEST 不变性 | 有 | **移除** | 新 merge 不改/不读 manifest；preflight/prepare/push/publish 受保护 manifest 拦截保留 |
| G5 项目检查 `npm run test:all` | 有（冷 miss，约 95–110s） | **移除** | 对应 G5 移入 merge 前独立验收；publish 仍直接运行配置检查，无旧 merge 检查缓存 |
| F1 fast-forward 可行性 | 有 | **保留** | `merge-base --is-ancestor <HEAD> <candidate>` 失败 `FAIL FAST-FORWARD`，不发 ref |
| 候选 SHA 精确性 | 部分 | **保留并强化** | 必须完整 40/64 位 hex，且 `rev-parse --verify <sha>^{commit}` 结果精确等于输入；拒 branch/tag/缩写/tag 对象/tree/blob/缺失对象 |
| branch/dirty/HEAD 前置检查 | 有 | **保留** | porcelain v2 一次读取 branch、staged/unstaged/untracked、HEAD；脏路径输出可读且不清理/覆盖；git-ignored 允许且 `--no-overwrite-ignore` 不覆盖 |
| 发散/目标已领先拒绝 | 有 | **保留** | `merge-base --is-ancestor` 退出 1 返回 `FAIL FAST-FORWARD` 并提示 rebase，不改 ref |
| merge 后最终 HEAD/branch/干净复核 | 有 | **保留** | 终检核对最终 branch=目标、HEAD 恰等于候选、工作树干净；并发 ref/脏文件 race 具名失败 |
| 已是候选幂等 | — | **保留** | `merge --ff-only` 到同 SHA 幂等成功 |
| intent/receipt/resolution/check-cache 产物 | 有 | **移除**（merge 无文件产物） | push/publish 账本与恢复保留；遗留旧 `intent-merge-*.json` 仍由 `record-receipt`/`release-intent` 恢复 |
| `merge --check-only` | 旧文档预检入口 | **移除并迁移** | 预览迁移 `preflight`/`dry-run`，证据绑定 `prepare`，落地用显式目标工作树/分支/完整 SHA 的 `merge`；旧 flag 返回 `FAIL ARGS` 迁移提示 |

## 真实事故证据质量与限制

- 工单来源只区分：报告文本错误、确实拦住的 manifest 不匹配（未附可独立复核的原始事故记录）、已授权的保护路径命中（G4 waiver，不算事故）、隔离并发复现（不算生产事故）。本记录没有逐项真实生产事故日志/案例可供引用。
- 因此各项检查的“真实拦截事故”证据质量均为 **未知 / 要求决策**（需 Coordinator 决定是否补充逐项事故证据）；不把复现、豁免或测试通过算作生产事故。候选 SHA 精确、dirty/staged/untracked 拒绝、fast-forward、最终 HEAD/branch 复核等是**用户明确要求的安全不变量**，已由真实 Git 回归与本次真实候选运行验证，但不据此声称它们曾拦住真实事故。
- 旧计时包含本地 merge 的完整门禁与真实 `npm run test:all`；新计时只覆盖已定位为本地放置动作的精确 SHA fast-forward，独立验收/测试成本仍在 merge 前发生且不在该窗口内。两者不是完整交付工作范围差，**不得外推为生产全生命周期收益**；也不外推到其他仓库、主机、并发或生产批次。旧入口 3 次中的 `110.426s` 波动如实保留，未重试或调参。
- 本次只记录隔离真实克隆中的测量证据，真实验收标准、push/publish 与硬覆盖门禁、旧意图恢复均保留在实现中；真实主检出与远程未被写入，无 push/publish。

## 最终候选 52e7a1eaae25d288018658c51b5b47c2141f0133 独立复测（config.check 移至 prepare）

- 脚本身份：被测生产脚本 `skills/rope-go/scripts/delivery-gate.mjs@52e7a1eaae25d288018658c51b5b47c2141f0133`，SHA-256 `df7a39ab7a16298f5487aa44c99675685fb33f431be69c819ab11260133dc11d`（Git blob SHA-1 `c03418b7dc341d3d16103013ce0fb583c74a78e7`，与 52e7a1e 树中 blob 逐字节相同）。本小节只绑定该候选；上面 65eea2b/`6443ddb0…` 与 eac2335/0.173s 数据保留为历史，不与本候选混用。
- 独立席位任务：本候选测量由独立验收席位执行，任务 `task_4563dcc9a540` / dispatch `ctx_a5353cd91c9c`（首轮 `task_056039e920c6` / `ctx_243a2c7ded90`；续派仅修正证据 header，未改测量与 PASS 结论）；不记录会话标识、handle 或用户名。
- 隔离真实克隆：目标基于 `6a6fbddf782d9ed247f1e165d8630a7f8aab9602`，从 `main` fast-forward 到真实候选 `166cff8d2e36802f99e9d3af0607f6729225fcdf`；单条操作员命令为 `node <gate> merge --repo <clone> --target-branch main --candidate-sha 166cff8d2e36802f99e9d3af0607f6729225fcdf`，无并发、无重试。
- 计时口径：与旧基线/上一轮相同的对称点击后口径——门内成功路径恰 5 个 git 子进程（pre-status、exact commit `rev-parse`、`merge-base --is-ancestor`、`merge --ff-only --no-overwrite-ignore`、final status）加外部 1 次确认的 2 个 git 命令（`rev-parse HEAD`、`status --short`，复核 final SHA/干净），共 7 个 git 子进程、顶层 3 条命令，含 node 启动。
- 三次实测：`0.175s`、`0.164s`、`0.184s`，exit 0，final HEAD 均为 `166cff8d2e36802f99e9d3af0607f6729225fcdf`、branch `main`、工作树干净；median `0.175s`。相对旧中位 `94.921s` 比例 `0.175 / 94.921 ≈ 0.00184`（约 1/542）；该比例只适用于相同点击后本地动作口径，不可外推整体成本。
- 口径变更披露：旧 G5 `config.check`（基线为 `npm run test:all`，约 95–110s）已从 merge 计时内移出，改由点击合并前的独立验收 `prepare` 在精确候选 SHA 的隔离 detached worktree 完整执行并记录 `projectCheck`；检查仍完整执行，未减少工作量或验收标准。因此 `0.175s` 是合并点击后耗时，**不是**验收到完成的全程，也绝不能被表述为整体交付工作量下降；独立验收/配置检查/测试成本仍在 merge 前发生。
