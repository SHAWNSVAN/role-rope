# E2/E3/E4 experiment wall-time candidate

状态：**候选实现 + 同机同条件对照 + 路径可移植性复核完成，仅覆盖 E2/E3/E4 实验入口，未重跑 410 步整批。** 基线 commit `6a6fbddf782d9ed247f1e165d8630a7f8aab9602`。历史替代输入、unknown/uncertain 和完整批次验收限制沿用基线 README（`<PERF_BASELINE_WORKTREE>/experiments/rope-batch-performance/README.md`），本记录不把实验耗时比例外推成完整主批次已达标。

测量环境（未核验项除外）：<LOCAL_HOST>，Apple M3，8 核，macOS 27.2.1 arm64，Node v26.15.1，Git 2.54.0，`os.availableParallelism()=8`。基线轮开始/结束 1 分钟 loadAvg 约 4.58→4.49、4.49→4.55、4.55→3.98；候选轮约 5.05→5.89、5.89→6.04、6.04→6.40，候选在更高系统负载下测量。

## 根因与改动边界

- E2 共 52 次完整 gate 调用；PATH 计数显示整脚本约 1684 次同步 git spawn（E3 208、E4 348），`spawnSync` 串行阻塞事件循环；E2 每个 fixture 初始化约 145ms（`makeFixture`），E4 初始 fixture 约 460ms。
- 场景级依赖：E2 的矩阵/成功/直连/批准拒绝场景彼此独立；E3 的 5 组场景彼此独立；E4 的 A/B 两套仓库、配置/证据交换检查、移动/重克隆检查只在明确位置共享只读证据或独占路径，已在 A issueDir 被变更检查写入前做同步快照以隔离 `swap evidence A into B`，并保持原有输出记录顺序。
- `experiments/lib/concurrency.mjs`：提供异步子进程、有序结果 bounded pool（失败后停止派发新任务并等待在飞任务收尾）、信号中断（杀活动子进程、让场景 `finally` 清理 fixture，SIGINT/SIGTERM 退出码 130/143）。默认并发 `max(1, min(4, availableParallelism()-1))`，本机为 4；`ROPE_EXPERIMENT_CONCURRENCY` 可覆盖且校验为正整数。E4 阶段四外层并发为 `concurrency-1`，内部 move/reclone 检查用 2，实际并发进程数不超过 `concurrency`。
- E2/E3 场景在各自 `mkdtemp` 目录、Git refs/入口和环境内运行；E4 保持 A/B 各自 repo/config/evidence，仍只用本地 bare remote 与 fake publish，不执行真实 push/publish/merge。没有删减断言、跳过实际 gate 命令或改变测试数据；中断或 fixture 初始化失败会清理临时目录。

## 命令与结果

同机顺序隔离运行（单入口串行，脚本内部 bounded 并发；基线与候选分别 3 轮）：

```sh
node experiments/e234-parallel-speedup/bench.mjs --label baseline --rounds 3 \
  --out experiments/e234-parallel-speedup/results/baseline.json
node experiments/e234-parallel-speedup/bench.mjs --label candidate --rounds 3 \
  --out experiments/e234-parallel-speedup/results/candidate.json
node experiments/e234-parallel-speedup/verify.mjs \
  --baseline experiments/e234-parallel-speedup/results/baseline.json \
  --candidate experiments/e234-parallel-speedup/results/candidate.json
node --test tests/experiment-e234.test.mjs
node --test tests/s3-child-delivery.test.mjs
```

| 入口 | 基线轮 ms | 基线中位 | 候选轮 ms | 候选中位 | 候选/基线 |
|---|---|---|---:|---|---:|---:|
| E2 | 27347.2 / 25573.0 / 25404.6 | 25573.0 | 8928.7 / 8106.0 / 7738.7 | 8106.0 | 31.7% |
| E3 | 5416.6 / 5479.0 / 5464.9 | 5464.9 | 2139.7 / 2073.0 / 2109.4 | 2109.4 | 38.6% |
| E4 | 6963.6 / 7141.7 / 6998.2 | 6998.2 | 3752.0 / 3688.6 / 4213.4 | 3752.0 | 53.6% |
| 合计（中位相加） | 38036.1 | 38036.1 | 13967.4 | 13967.4 | 36.7% |

`verify.mjs` 在 9 组轮次上全部 `report_equal=true status=0`（路径、提交/配置哈希归一化后 stdout/stderr 与基线一致；E2 40 行、E3 5 行、E4 28 行，E4 计数 19 passed / 7 rejected；local-merge-path 替换 merge 后，脚本与基线报告契约同步移除旧 merge/--check-only 场景，性能表未重测）。原始报告与逐轮时间、loadAvg 在各入口的完整 stdout/stderr 保存在 `results/baseline.json`、`results/candidate.json`；`entries.*.sourceSha256/libSha256` 标识被测源码版本。

功能/中断回归：`tests/experiment-e234.test.mjs` 7 项（bounded 顺序/上限/失败停止派发、子进程非零退出与 abort、E2/E3/E4 与基线报告契约一致、3 个入口 SIGTERM 退出码 143 且无残留 fixture）；`tests/s3-child-delivery.test.mjs` 4 项通过。E3 原有 SIGKILL/故障传播场景仍完整运行并通过。

## 路径可移植性复核

- `normalize.mjs` 将临时 fixture 根路径（含空格）规范为 `<ROOT>`，将当前仓库检出的字面路径和 `pathToFileURL` 编码形式规范为 `<REPO>`，只归一化随运行变化的 64/40 位提交/配置哈希及 `config=`/`intent_old_ref=` 字段；保留相对 gate 路径和 `GATE ... sha256=` 稳定摘要，不再做全局十六进制替换。`bench.mjs` 写报告时只规范检出根前缀；`results/baseline.json`、`results/candidate.json` 的检出绝对前缀已更新为 `<REPO>`，其余原始报告内容不变。
- 同根因修复 `URL.pathname` 编码问题（含空格路径会变成 `%20` 导致找不到模块）：`experiments/s2-approval-recovery/lib.mjs` 和 `tests/` 中同类 `new URL(...).pathname` 均改为 `fileURLToPath(new URL(...))`，不改变测试语义。
- 实际 clone/worktree 验证（候选提交，两条不同含空格路径）：clone `/private/tmp/ver-fix-e234/clone one with space` `npm run test:all` exit 0，159/159 pass（92980.9ms）；worktree `/private/tmp/ver-fix-e234/worktree two with space` `npm run test:all` exit 0，159/159 pass（104003.8ms）；两处 `node --test tests/experiment-e234.test.mjs` 10/10 pass。
- 变异检测（同一 clone，改后恢复原文件）：把 `s3-child-delivery/lib.mjs` 的 `GATE` 指向仓库外同相对后缀路径 `/private/tmp/ver-fix-e234/fake gate root/skills/rope-go/scripts/delivery-gate.mjs`，集成测试 exit 1 报 `e4 report changed`；把 E2 报告字段 `side_effect_unchanged=` 改错，exit 1 报 `e2 report changed`；给 `delivery-gate.mjs` 追加一句注释，exit 1 报 `e4 report changed`（稳定 `sha256` 摘要被保留，所以内容改错会失败）。
- 测量记录早于上述路径可移植性补丁；补丁只改路径解析和报告前缀归一化，不改场景、命令、断言或测试数据，原轮次墙钟与归一化报告结论仍成立；`results/*.json` 的 `sourceSha256/libSha256` 保留测量时值。

## 局限与风险

- 只优化实验脚本入口；E2/E3/E4 在初步基线占命令耗时 89.3% 但含替代输入，不能据此宣称完整真实 410 步批次或所有历史入口已达 60%。整批需在安静环境按基线 README 第 7 节重新做 ≥3 轮完整验收。
- 候选与基线不是同一时刻负载；候选轮次 loadAvg 更高，方向对候选不利；仍建议在有后台负载时重复测。
- E4 仍保留约 460ms 的同步 fixture 初始化（未并行化 A/B 建库）和约 12 个顺序 gate 关键路径；若继续压缩需并行初始化或减少 gate 内同步 git 调用，可能扩大改动面到共享 gate/初始化契约。
- 并发上限按 `availableParallelism()-1` 截到 4；低核机器自动降为 1–2，吞吐会下降但不改变语义。中断只覆盖 SIGINT/SIGTERM 与直接子进程清理，不处理外部网络。
