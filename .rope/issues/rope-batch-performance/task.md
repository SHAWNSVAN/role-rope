# Rope 性能候选追踪合同：rope-batch-performance

状态：**单一可交付性能候选，待独立验收。** 用户已明确批准以已记录的固定合成 410 步回放作为性能验收口径：三轮交错候选/基线墙钟每轮严格 <60%，同时核心功能不得有损。本候选由干净基线 `6a6fbdd` 创建的新分支 `rope-performance-clean-candidate` 上的**单个新提交**构成（父提交只有 `6a6fbdd`，不含旧 `8f9398f`/`e3a3b38`/`18b1c9c` 或旧整合临时历史作为祖先）；旧工作分支已原样保留。三对性能数据在 `18b1c9c` 上测得，最终新提交未重新实测，**不能把 18b 测试直接等同新 SHA**；须按第 4 节精确 tree diff 与受影响测试证据由独立验收确认。不得真实交付；本文件不是 coordinator-owned `manifest.json`/verdict。

## 1. 用户批准口径、固定合成回放与限制

用户已明确批准改用**固定合成 410 步回放**作为性能验收口径：同机同配置三轮交错候选/基线，**每轮候选/基线墙钟严格 <60%**，核心功能不得有损。该口径不是完整真实批次，不宣称内容级完全等价、真实批次 60% 或核心功能验收通过。

- **固定合成输入来源**：`experiments/rope-batch-performance/trace-deidentified.json`（SHA-256 `334ecb966ae2448df963b3da500f992aa0718de5d21935133a53eabf052b4c71`）保持 48 小时窗口 `2026-12-27T12:20:34Z`–`2026-12-29T12:20:34Z` 的 410 步顺序/结构（17 次未执行尝试单列，55 个来源仅存 `session-<10hex>`/`log-<10hex>.jsonl` 哈希标识；steps 仅含 `seq/ts/source/entry/origin/outcome/duration_ms/case` 元数据，无原始命令或输出正文）。`fixtures/` 含 89 个形状保持合成证据文件与 116 个合成 role-data 文件（其中 30 个 JSON 因合成序列化有 `shapeDelta`）；固定 fixtures 摘要 `da08dd38a5e9735525b07ffd19e99550d35c5771131fa1c0b570c03f2d4d4ab4`（`fixtures/evidence-map.json` SHA-256）。原始证据、原始映射和 Pi 记录只在本地 ignored `.local/`，不进入 Git；合成文本与真实文本**内容非完全等价**。
- **固定代码、硬件与配置**：baseline 执行代码 `6a6fbddf782d9ed247f1e165d8630a7f8aab9602`（实际测量宿主 `40c7700d4bc1d4c4ca65a86dc24a591b33ab67fd`，已核对与 `6a6fbdd` 差异仅为 `experiments/rope-batch-performance/`）；候选测量主机 `18b1c9c68f335356f16c951f69f613ffb53aebd1`；总仓固定 `5ca06476f00c5d10c3062bcceb2a8906117fdf66`。硬件 Apple M3 8 核、16 GiB、macOS 27.2.1 arm64、Node v26.15.1、Python 3.9.6、Git 2.54.0（基线记录，候选准备阶段未重测）。每轮独立隔离沙箱、冷应用缓存，环境隔离 fake `HOME`、沙箱 `TMPDIR`、`GIT_CONFIG_GLOBAL=/dev/null`、`GIT_CONFIG_NOSYSTEM=1`、`PYTHONDONTWRITEBYTECODE=1`、`NO_COLOR=1`；不与其他长基准并发。
- **三对墙钟数据（交错顺序）**：

| 对 | 顺序 | baseline wall / command | candidate wall / command | 候选/基线 wall | wall 变化 |
|---:|---|---|---|---:|---:|
| 1 | baseline→candidate | 452.846s / 441.266s | 209.643s / 197.185s | 46.29% | -53.71%（2.16×） |
| 2 | candidate→baseline | 461.495s / 448.656s | 205.026s / 192.849s | 44.43% | -55.57%（2.25×） |
| 3 | baseline→candidate | 445.356s / 433.585s | 199.291s / 187.173s | 44.75% | -55.25%（2.24×） |
| 均值 | 3 对 | 453.232s / 441.169s | 204.653s / 192.403s | 45.16% | 平均 2.21× |

  6 次运行均完成 410 步，pass 333 / fail 77 / unknown 0，comparable 275 / matched 264 / substituted 24，逐轮退出/结果分布一致；三对候选/基线 wall 均严格 <60%。

- **按入口/子集分解与披露**：production 子集 183 步 command 各对 baseline→candidate 为 24.220→21.454s（-11.4%）、22.543→24.874s（+10.3%）、24.612→21.250s（-13.7%），方向相反，均值 23.791→22.526s（-5.32%），**不能证明生产子集净收益**；每轮 149 pass / 34 fail / sub 7 一致。verified 子集 282 步 command 均值 415.043→167.392s（仅固定合成输入聚合，不代表内容级等价）。E2/E3/E4 32 次调用 origin 全为 dev-validation(21)/retry(11)、production 0；原基线命令耗时占比约 89%（production 仅 5.5–6.0%）；第 3 对 e2 -66.9%、e4 -47.8%、e3 -59.7%、detect-harness -32.3%，非实验入口多在 ±10% 波动且多数略升（+5%~12%），不能据此声称生产净收益。
- **负载记录**：`results/compare/integrated-18b1c9c/load-observations.json`；对 1 baseline loadAvg 4.96→2.12、candidate 2.12→5.53（heavy 含 Orca/node/mds/locationd/verge-mihomo）；对 2 candidate 3.16→5.62（起始瞬态 Python 98.8%）、baseline 7.24→2.60（结束 pi 35.7%、Orca 21.7%）；对 3 baseline 3.18→3.36（Orca 65.6%）、candidate 2.20→6.09（Orca 86.3%→29.4%）。无其他长基准并发，但 Orca/mds/系统后台持续活动，非绝对静默。
- **替代、历史未知与等价性限制**：固定合成重放有 **24 个替代步骤**（8 prepare-brief-super、7 inventory、9 dispatch-diagnostics；seq 列表见 `audit-summary.json`），**135 个历史结果 unknown/uncertain**（133 unknown + 2 uncertain，未伪造成功/失败）；11 条历史不匹配已审计（4 复合 shell 归属偏差 seq 15/18/54/115，2 旧 doc 工作树失败 seq 306/307，5 提交前 dev 旧版 E2/E3/E4 失败 seq 343/344/345/356/373）。等价性只能分层声明：23 个非 waiver JSON presence-only；5 个 waiver DIFF 目录仅状态/退出/数量/规模等价、**文本不等价**；dispatch 11 步不读取 shapeDelta JSON；152 个 task.md 仅要求非空并原文嵌入、内容必然不等价；30/116 role-data JSON 有 shapeDelta，受 inventory(16)+dispatch-diagnostics(11)+rope_inventory_batch(1) 共 28 步保守单列；prepare-brief 152 映射不能称真实内容已验证。历史基线 2 轮/108 替代只在 `results/baseline-main-batch-sanitized.json` 作 caveat，不能作为完整真实批次验收或 60% 声明。

## 2. 用户全部 Rope 入口范围

主批次按 410 步固定 trace 计入；测试/开发夹具刻意排除在主负载之外，只在独立回归验收时运行。

| 入口 | 归属 | 每轮步数 | 说明 |
|---|---|---:|---|
| `skills/rope-go/scripts/delivery-gate.mjs` | 主批次 | 82 | 隔离临时 repo/bare 夹具重放，无真实 merge/push/publish |
| `skills/rope-go/scripts/inventory.mjs` | 主批次 | 16 | 当前固定合成输入下 7 步替代输入，不能称等价 |
| `skills/rope-go/scripts/dispatch-diagnostics.mjs` | 主批次 | 11 | 当前固定合成输入下 9 步替代输入，不能称等价 |
| `skills/rope-init/scripts/install-roles.mjs` | 主批次 | 8 | 写入隔离目标副本 |
| `skills/rope-init/scripts/detect-harness.mjs` | 主批次 | 15 | 真实只读 Orca CLI 查询；依赖宿主 Orca 环境 |
| `skills/rope-init/scripts/prepare-worktree-brief.mjs`（role-rope 内） | 主批次 | 2 | 历史结果不一致项保留说明 |
| `bin/rope.js` | 主批次 | 14 | 写入临时 skills target |
| 总仓 `src/prepare-worktree-brief.mjs` 接线 / 已安装副本 | 主批次 | 163 | 当前固定合成输入下 8 步替代（历史基线曾 93 步回退占位输入），替代输入不得计入等价比例 |
| 总仓 `scripts/check_docs.py` | 主批次 | 66 | 固定大仓快照 |
| 总仓 `scripts/rope_inventory_batch.py` | 主批次 | 1 | 固定夹具重放 |
| `experiments/s2-approval-recovery/e2-approval.mjs` | 实验/验证 | 11 | 自包含实验；本候选优化入口 |
| `experiments/s2-approval-recovery/e3-recovery.mjs` | 实验/验证 | 7 | 自包含实验；本候选优化入口 |
| `experiments/s3-child-delivery/e4-child.mjs` | 实验/验证 | 14 | 自包含实验；本候选优化入口 |
| `experiments/lib/concurrency.mjs`、`experiments/s2-approval-recovery/lib.mjs`、`experiments/s3-child-delivery/lib.mjs`、`experiments/e234-parallel-speedup/*`、`experiments/single-delivery/*` | 辅助库/验证 | 通过入口覆盖 | 非独立生产入口；e2/e3/e4 与单次门禁验证由本候选提供 |
| `experiments/rope-batch-performance/*` | 测量/记录/审计 | 0 | 基准 runner、合成 fixtures、脱敏结果与审计记录，不是 410 步被调入口 |
| `.agents/skills/upstream-harvest/scripts/allowlist-diff.sh` | 仅覆盖/未运行 | 0 | 仅语法验证，窗口无历史执行 |
| `.agents/skills/upstream-harvest/scripts/ensure-clone-and-tip.sh` | 仅覆盖/未运行 | 0 | 依赖真实远程 clone/fetch，不纳入主批次；本候选不触碰网络 |
| `tests/*.test.mjs`（当前 13 个，含 `experiment-e234.test.mjs`） | 开发夹具 | 0 | `node --test` 不混入主负载 |
| 总仓 `tests/test_*.py`（4 个） | 开发夹具 | 0 | 作为 `config.check` 内容进入 G5 探针，不作为独立执行步骤 |
| 总仓 `scripts/run-probe-weekly.sh` | 越界/非 Rope | 0 | 非 Rope 入口，未纳入范围 |

## 3. 本候选实际修改

本候选从干净基线 `6a6fbddf782d9ed247f1e165d8630a7f8aab9602` 新建独立分支，把完整集成变更合并为**单个新提交**（父提交只有 `6a6fbdd`），不携带 `8f9398f`/`e3a3b38`/`18b1c9c`/旧整合临时历史及其旧隐私对象作为祖先；旧工作分支已保留。新提交内容与改动如下：

1. **E2/E3/E4 有界并发**（内容源自已独立验收的 `8f9398f`，测试用户标识已脱敏）：
   - `experiments/lib/concurrency.mjs` 提供异步子进程与有序结果 bounded pool；默认并发 `max(1, min(4, availableParallelism()-1))`，`ROPE_EXPERIMENT_CONCURRENCY` 可覆盖为严格正整数；失败后停止派发并等待在飞任务，SIGINT/SIGTERM 终止活动子进程并让 fixture 清理，退出码 130/143。
   - E2/E3/E4 把独立隔离场景并行化，保留原有断言、输入、输出顺序与故障传播；E4 保持共享证据/路径写入顺序并对 A issueDir 做同步快照以隔离移动/重克隆场景。
   - 原独立验收记录（同机同条件 3 轮中位，基线 `6a6fbdd`）：E2 25573→8106ms（31.7%）、E3 5465→2109ms（38.6%）、E4 6998→3752ms（53.6%），合计 38036→13967ms（36.7%）；9 轮规范化报告 `report_equal=true`，保持 E2 53 行、E3 5 行、E4 28 行及 E4 19 passed / 7 rejected 语义；中断与故障回归测试通过。该结果只覆盖 E2/E3/E4 实验入口，不能外推为完整批次数值。
2. **单次正式交付流程文档与隔离验证**（内容源自已独立验收的 `e3a3b38`，结果临时路径已脱敏）：
   - 仅修改 `skills/rope-go/references/execution-rules.md`、`skills/rope-init/references/role-kit-config.md`、`skills/rope-init/references/role-kit/roles/coordinator.md` 三份文档：`merge --check-only` 仅在等待授权、需要用户预检 PASS/FAIL 或用户明确要求时运行；已有用户授权（含提前授权）且独立验收与 `prepare` 证据就绪时直接运行一次正式 `merge`，仍在创建 intent/移动 ref/写 receipt 前完整执行验收、审批、G1-G5、H1、F1 与 pre-intent 检查；不删减或绕过任何门禁。
   - 明确保留当前 `6a6fbdd` 的 G5 缓存语义：只缓存 G5 项目检查 PASS 到 `.rope/issues/<slug>/check-cache.json`，不缓存审批、验收或 protected-path 检查；G5 缓存改动代码未合入本候选。
   - `experiments/single-delivery/verify.mjs`、`README.md` 与两份结果记录隔离真实 CLI 对比：两轮中直接 merge 一次 gate/一次 G5 评估（421/422ms）与 check-only 后 merge 两次 G5 评估（853/728ms，当前 cache 下配置检查执行 1 次），并保留 tampered acceptance、G5 失败、缺审批、并发 merge 的退出码/ref/证据/缓存 side-effect 探针结果。
3. **固定合成 410 步实验记录与验收口径**（来自干净实验提交 `ac45651`，223 文件）：新增 `experiments/rope-batch-performance/` 下 README、去标识 trace、合成 fixtures（89 证据 + 116 role-data + evidence-map）、`bench-comparison.mjs`（blob `4ee97f0ca3a8542f4de2f711399a589832fc26c0`）、`build_sanitized_comparison.py`（blob `8c6f17972ed543bf0290af47bab575f38ff8ce3f`）、`g5-probe.mjs`（blob `baa0fe98e3f226e3cd2731af8eb9a8268a6f7bc6`；相对本地 `40c7700` 仅将默认 super 路径改为 `ROPE_SUPER_REPO` 环境/必填参数，不用于 410 步整批性能运行）、脱敏历史基线/G5 probe/三对对比/负载/审计结果。原始证据与映射只在本地 ignored `.local/`。
4. **本轮产物脱敏**（不弱化断言/测试，不改有效差异）：
   - `experiments/s2-approval-recovery/e3-recovery.mjs`（4 处）、`experiments/s2-approval-recovery/lib.mjs`（1 处）、`tests/s2-delivery-actions.test.mjs`（5 处）中的真实用户名测试标识统一替换为通用测试值 `user:test-user`，所有引用保持一致。
   - `experiments/e234-parallel-speedup/README.md` 中本地基线工作区路径改为 `<PERF_BASELINE_WORKTREE>/experiments/rope-batch-performance/README.md`，主机名改为 `<LOCAL_HOST>`。
   - `experiments/e234-parallel-speedup/results/baseline.json` 与 `candidate.json` 各 54 处系统临时目录绝对路径根改为 `<ROOT>`；`experiments/single-delivery/results-run1.json`、`results-run2.json` 各 2 处 `approvalPath` 系统临时目录根改为 `<SANDBOX>`。
   - `results/*.json` 中 `sourceSha256/libSha256` 保留测量时源码版本值（README 已说明），未更新为脱敏后源码哈希；未改动 gate checksum `0dc975f23597af8b7657655c8838f1bd8de4585c31fae86787cacd4addd7e3fd`。
5. **追踪合同**：重写本文件 `.rope/issues/rope-batch-performance/task.md`；不生成或改写 coordinator-owned `manifest.json`、verdict、approval 或 receipt，不操作主检出。

**明确排除**：不引入未合并的 unsafe G5 cache 候选（`7b8060f` / `rope-performance-g5` 线）；不让旧 `8f9398f`/`e3a3b38`/`18b1c9c`/旧临时历史成为新提交祖先；不提交未脱敏原始证据或原始映射；不改 `AGENTS.md`、`docs/HANDOFF.md`、gate 代码或主检出；不进行真实 merge/push/publish、远程抓取或主检出写入；不写 coordinator-owned manifest/verdict。

## 4. 验收项、精确差异审计与剩余证据要求

已完成的候选集成与检查（本次准备阶段实测）：

- 新分支 `rope-performance-clean-candidate` 从 `6a6fbdd` 创建，最终为单个新提交（`git rev-list --parents -n 1 HEAD` 只有 `6a6fbdd`；最终 SHA 见提交回执）。旧分支保留在本地，不作为交付候选。
- `git diff --check`（工作树/脱敏与合同改动无空白错误）通过；`git diff --check 6a6fbdd HEAD` 的全部提示仅位于 `experiments/rope-batch-performance/fixtures/**` 合成 fixture（141 处行尾空白与若干 JSON EOF 空行，来自 `ac45651` 的形状/字节保持合成输入，本轮刻意不改变其形状）；代码、skills 文档、既有结果与本 task.md 无提示。`grep -rn "ADR [0-9]" skills/` 匹配 0 条；受影响 JS `node --check` 全部通过；`build_sanitized_comparison.py` 语法编译通过；gate `skills/rope-go/scripts/delivery-gate.mjs` SHA-256 保持 `0dc975f23597af8b7657655c8838f1bd8de4585c31fae86787cacd4addd7e3fd`。
- 受影响测试：`node --test tests/experiment-e234.test.mjs tests/s2-delivery-actions.test.mjs` 19 tests / 19 pass / 0 fail（约 37.7s）；`node experiments/single-delivery/verify.mjs`（隔离临时夹具）exit 0（约 4.5s）。未运行大型 `npm run test:all`、完整 410 步新批次或真实交付；功能/核心语义最终仍需独立验收。
- **隐私与原始记录扫描（全新增对象）**：对最终 `base..HEAD` 可达的全部新增/修改 blob（含本 task.md、所有实验记录与合成 fixtures）、提交信息和可达 metadata 扫描本地绝对目录、系统临时路径、主机名、真实用户名、会话/密钥模式与原始 stdout/stderr 记录字段。253 个新增/修改路径及新 blob 中：本地用户目录、系统临时路径、主机名、真实用户名、会话/密钥模式均为 0 命中；唯一绝对路径字面量是既有合成测试示例（`tests/smoke.test.mjs` 通用示例路径，base 已存在且保持），不是私有信息；raw stdout/stderr 字段仅保留在既有已接受且已脱敏占位的 E2/E3/E4 结果与测试夹具代码中，`ac45651` 新增实验记录 0 命中原始输出/记录字段。`experiments/rope-batch-performance/` 中 89 个证据文件与 116 个 role-data 文件均为合成/空内容或脱敏 JSON；trace 410 步仅元数据，来源为 `short_hash` 生成的哈希标识；原始证据/映射仅本地 ignored `.local/`。旧 `8f9398f`/`e3a3b38` 等含旧标识的提交对象不在新提交祖先中、不可由交付候选分支到达；既有 base 公开项目元数据（公开仓库 URL/版权）保持不变。提交 author/committer 元数据沿用仓库既有 git 身份，无新增私有字段；提交说明不含敏感内容。
- **旧候选 `18b1c9c` → 最终 HEAD 精确 tree diff 审计**：预期且实测仅以下四类差异，无其他路径：
  1. 新增 `experiments/rope-batch-performance/**` 223 个文件（干净合成实验记录）。
  2. 修改 `.rope/issues/rope-batch-performance/task.md`（冻结合同）。
  3. 测试用户名标识替换（`experiments/s2-approval-recovery/{e3-recovery,lib}.mjs`、`tests/s2-delivery-actions.test.mjs`，仅旧真实用户名测试标识→`user:test-user` 字面值）。
  4. 文档/历史结果占位替换（`experiments/e234-parallel-speedup/{README.md,results/baseline.json,results/candidate.json}`、`experiments/single-delivery/results-run{1,2}.json`，仅路径/主机名占位）。
  除上述标识与占位字面替换外，无逻辑/断言/命令/门禁/运行脚本改动；E2/E3/E4 运行代码仅测试用户字面值替换，实测受影响测试 19/19 与单次交付验证通过，未弱化断言。**但 `18b1c9c` 的基准数据是在脱敏前树测得，不能伪称其直接绑定最终运行内容**：`e3-recovery.mjs`/`lib.mjs` 的源码哈希已因字面值替换变化（结果中保留测量时哈希），必须由独立 Verifier 基于精确 diff 判断是否接受该等价迁移，必要时在最终 SHA 重跑三对或 410 步。

独立验收前必须补齐：

1. **最终 SHA 复验**：独立 Verifier 须核对最终提交只有父 `6a6fbdd`、旧隐私提交不在祖先中、新分支单提交、精确 tree diff 与上述四类一致、无 coordinator-owned manifest/verdict 被候选提交。
2. **固定合成 410 步性能验收**：按第 1 节固定 trace（SHA-256 `334ecb…`）、fixtures（`da08dd…`）、固定代码/配置与三对交错结果核验；三对候选/基线 wall 分别为 46.29%、44.43%、44.75%，均严格 <60%。确认最终候选与 18b1c9c 的精确差异可接受，或在最终 SHA 重跑三轮交错冷回放；同时保留每入口与 production 子集分解与负载记录。
3. **核心功能与失败语义验收（不得有损）**：逐入口保留退出码/输出契约（脱敏路径后）、副作用/缓存/证据契约、中断与并发失败行为；E2/E3/E4 报告等价格式与计数（E2 53 行、E3 5 行、E4 28 行、E4 19 passed/7 rejected）保持；单次交付失败夹具（验收被篡改、G5 失败、缺审批、并发 merge）结果与已记录一致；不删除或跳过任何断言。性能重放仅证明固定合成输入上的 333 pass/77 fail 分布一致，不替代完整功能/交付测试；独立 Verifier 须在独立时间窗运行 `npm run test:all` 或等价全套回归并核对 G5 安全矩阵（ignored 任意文件、brief 内容/类型/目录/symlink、外部文件读取、env/toolchain 变化、`config.check` 外部命令，冷/热缓存）。
4. **等价性、隐私与披露限制**：24 替代步骤、135 历史 unknown/uncertain、文本内容非完全等价、production 子集无可靠净收益、不是完整真实批次，必须继续如实披露；候选不改变 gate 代码；不提交 Pi 会话原文/原始命令/结果正文/本机原始 fixture/敏感环境；无真实 merge/push/publish/网络/主检出写入；旧隐私历史不得通过分支祖先或对象泄漏进入交付。
5. **最终结论**：在用户批准的固定合成 410 步简化口径下，18b1c9c 的三对墙钟记录满足每轮严格 <60%；本候选在最终 SHA 独立验收（含 18b 到最终 diff 判定及核心功能与失败语义）前保持“待独立验收”，不得真实交付，不得声称完整真实批次或内容级完全等价。功能最终还需独立验收。
