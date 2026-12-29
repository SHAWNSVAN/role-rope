# Rope 性能对照记录（干净可交付版）

本提交从干净的 role-rope base `6a6fbddf782d9ed247f1e165d8630a7f8aab9602` 创建，不包含历史本地实验提交对象或原始私有材料。原始证据、会话记录、原始 issue 内容和映射只保留在本地 ignored 目录；本提交只含合成 shape-preserving fixtures、去标识 trace、脱敏结果和可配置路径的代码。

## 1. 固定输入与代码

- baseline 被测执行代码：固定基线 `6a6fbdd…` 的 `bin/skills/experiments`（实际测量宿主为本地实验提交 `40c7700d4bc1d4c4ca65a86dc24a591b33ab67fd`，与 `6a6fbdd` 的差异仅为 `experiments/rope-batch-performance/` 实验记录目录）。
- candidate：`18b1c9c68f335356f16c951f69f613ffb53aebd1`（整合两个切片后的工作树；旧 `b7fe1ce`/`9027d99` 不作正式候选）。
- 总仓代码与数据固定：`5ca06476f00c5d10c3062bcceb2a8906117fdf66`；role-data 冻结自 nested role-rope `6a6fbdd…` 的合成快照。
- 固定 trace：`trace-deidentified.json`，410 步顺序/结构不变（SHA-256 见 `results/compare/integrated-18b1c9c/pair-summary.json`）。
- 固定 fixtures：`fixtures/`（89 个合成证据文件，精确字节/行结构；116 个合成 role-data 文件，其中 30 个 JSON 文件因合成序列化存在形状差异，见 `fixtures/evidence-map.json` 的 `syntheticShape`）。

## 2. 三轮整批结果（固定合成输入，交错顺序）

命令见第 5 节；每轮独立隔离沙箱、同机、同 super 提交、同固定输入，不与其他长基准并发。原始（已脱敏、去除输出正文/临时路径）结果在 `results/compare/integrated-18b1c9c/`。

| 对 | 顺序 | baseline wall / command | candidate wall / command | wall 变化 |
|---:|---|---|---|---|
| 1 | baseline→candidate | 452.846s / 441.266s | 209.643s / 197.185s | -53.71%（2.16×） |
| 2 | candidate→baseline | 461.495s / 448.656s | 205.026s / 192.849s | -55.57%（2.25×） |
| 3 | baseline→candidate | 445.356s / 433.585s | 199.291s / 187.173s | -55.25%（2.24×） |
| 均值 | 3 对 | 453.232s / 441.169s | 204.653s / 192.403s | 平均 2.21× |

- 6 次运行均为 410 步，pass 333 / fail 77，comparable 275，matched 264，substituted 24；各步退出/结果分布逐轮一致。
- production 子集 183 步 command 各对 baseline/candidate：24.220/21.454、22.543/24.874、24.612/21.250s（均值 23.791→22.526s，约 -5%）；方向在两对相反，不能证明生产净收益（每轮 149 pass/34 fail、sub 7 相同）。
- verified 子集 282 步 command 均值 415.043→167.392s（仅固定合成输入上的聚合，不代表内容级等价）；逐对见 `pair-summary.json`。

每入口命令耗时（第 3 对 baseline→candidate；前两对见 pair-summary）：
- e2-approval 262.66→86.95s（-66.9%）
- e4-child 95.14→49.63s（-47.8%）
- e3-recovery 36.65→14.79s（-59.7%）
- detect-harness 11.79→7.98s（-32.3%，依赖外部只读 Orca CLI 状态）
- prepare-brief-super 12.42→13.47s（+8.5%）
- delivery-gate 11.76→12.84s（+9.2%）
- check_docs 5.47→5.83s（+6.6%）
- inventory 2.30→2.42s（+5.3%）
- install-roles 0.89→0.94s（+5.0%）
- bin/rope.js 0.79→0.84s（+5.4%）
- rope_inventory_batch 0.70→0.78s（+12.0%）
- dispatch-diagnostics 0.59→0.62s（+5.4%）
- prepare-brief-rope 0.10→0.11s（+5.6%）

两轮 410 步退出/结果分布一致：pass 333 / fail 77；comparable 275；matched 264；substituted 24。历史未知/不确定：133 unknown + 2 uncertain（复合 shell 调用无法归属退出码）。

系统/负载观察（详细原始快照见 `load-observations.json`）：
- 对1：baseline loadAvg 4.96→2.12；candidate 2.12→5.53；heavy 记录见快照（含 Orca、node/mds 等）。
- 对2（candidate→baseline）：candidate loadAvg 3.16→5.62（起快照含瞬态 Python 98.8%，随即进程检查无重型 Python）；baseline loadAvg 7.24→2.60，结束 heavy 有 pi ~35.7%、Orca ~21.7%。
- 对3（baseline→candidate）：baseline loadAvg 3.18→3.36（起/终 heavy Orca ~65.6%）；candidate loadAvg 2.20→6.09（起快照 Orca ~86%，结束 Orca ~29.4%）。
- 无其他长基准并发；Orca/mds/系统后台始终有活动，非绝对静默；非实验入口约 ±10% 波动，不能据此判定生产净变化。

## 3. 审计：替代、历史不匹配与 E2/E3/E4

- 替代（substituted）：原基线历史 108 → 当前固定输入 24（8 prepare-brief-super、7 inventory、9 dispatch-diagnostics）。seq 列表在 `results/compare/integrated-18b1c9c/audit-summary.json`；其中 prepare-brief 的 89 个原缺失 issue 通过 shape-preserving 合成证据映射恢复，剩余为无法解析/临时生成的替代。
- 历史不匹配 11 条审计：
  1. 4 条（seq 15/18/54/115）是复合 shell/管道结果归属偏差（usage 文本/无关命令失败导致整条命令 exit 非零，入口本身失败未证实）。
  2. 2 条（seq 306/307）check_docs 在旧 doc 工作树上真实失败（缺失链接；固定快照通过）。
  3. 5 条（seq 343/344/345/356/373）是当日提交前 dev 工作树旧版本 E2/E3/E4 失败：s2 16:11→4b962ac 16:16、s3 16:53→988a2bf 17:05、fix1 18:28→6a6fbdd 18:46。当前固定基线 32 次实验重放全部 pass。
- E2/E3/E4 32 次调用全部 origin 为 dev-validation(21)/retry(11)，0 production；原基线命令耗时占比 88.9%，production 子集仅占约 5.5–6.0%。历史失败是开发迭代旧版本失败，不代表当前可执行真实负载。

## 4. 验收范围、披露与等价性分层结论

**验收范围：用户已明确批准以已记录的固定合成 410 步批次验收性能（三轮交错 baseline/candidate，固定 trace/fixtures/super 5ca06476，隔离副本）。这不是完整真实批次，不宣称内容级完全等价、60% 或核心功能验收通过。**

必须如实披露：
- 仍有 **24 个替代步骤**（8 prepare-brief-super、7 inventory、9 dispatch-diagnostics）。
- 历史结果仍有 **135 个未知/不确定**（133 unknown + 2 uncertain），未伪造成功/失败。
- **生产子集无可靠净提速**：183 步 command 三对为 24.220→21.454、22.543→24.874、24.612→21.250s，方向相反，均值 23.791→22.526s（-5.32%）不足以证明净收益；pass/fail 149/34 始终一致。
- **核心功能仍须独立验收**：本记录只覆盖固定合成输入上的性能重放，不替代功能/交付验收。
- 不能称为完整真实批次；原始证据、未脱敏输出与私有材料仅在本地 ignored，不进入 Git。

等价性分层结论：
独立语义核查（本地隔离，不复制原始内容）给出的具体分层：
1. 23 个非 waiver JSON：presence-only 使用，可证等价。
2. 5 个 waiver DIFF 目录：记录值存在差异，但状态/退出/数量/耗时规模等价；文本内容不等价。
3. dispatch 的 11 步：不读取 shapeDelta JSON。
4. 152 个 task.md：仅要求非空并原文嵌入；5 对 CLI 证明退出与耗时规模，内容必然不等价。
5. 30/116 role-data JSON 有 shapeDelta，由上述分层覆盖其使用方式；但内容级完全等价仍不能证明。受影响入口 inventory(16)、dispatch-diagnostics(11)、rope_inventory_batch(1) 共 28 步单列保守处理；prepare-brief 合成证据 152 映射步骤不能称真实内容已验证。
6. 仍有 24 个替代步骤（8 prepare-brief-super、7 inventory、9 dispatch-diagnostics）、133 个历史 unknown、2 个 uncertain；未伪造。
7. 结论：按用户批准范围可称“固定合成 410 步输入批次性能验收通过”，同时保留以上 24 替代、135 未知/不确定、生产无可靠净提速、核心功能待独立验收与内容不等价披露；不能称完整真实批次或内容级完全等价。

## 5. 可复现命令（路径由环境变量配置，无固定绝对路径）

```sh
ROPE_SUPER_REPO=<super repo path> \
TMPDIR=<isolated temp root> \
node experiments/rope-batch-performance/bench-comparison.mjs \
  --trace experiments/rope-batch-performance/trace-deidentified.json \
  --rope-repo <baseline or candidate checkout> \
  --super-repo "$ROPE_SUPER_REPO" \
  --super-code-commit 5ca06476f00c5d10c3062bcceb2a8906117fdf66 \
  --fixtures-dir experiments/rope-batch-performance/fixtures \
  --evidence-map experiments/rope-batch-performance/fixtures/evidence-map.json \
  --rounds 1 --mode cold --subset full \
  --out experiments/rope-batch-performance/results/compare/<name>.json
```

历史基线 2 轮结果与 G5 探针结果已脱敏保留在 `results/baseline-main-batch-sanitized.json`、`results/baseline-g5-probe-sanitized.json`；历史基线 caveat 仍适用（仅 2 轮、G5 负载偏高、108 替代等）。
