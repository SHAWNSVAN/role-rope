# 高收益组技能显式条件化对照

## 基线与条件

- Commit: `51d67e4e8333dd962b5e87961d2b518bc413d25d`（工作树另含已完成的 role-kit 显式条件化改动，未提交）
- 目标：高收益组 6 个英文技能文档，改为轻量 `WHEN/THEN`、`MUST/MUST_NOT` 显式条件写法，不套 ASC 固定 11 段骨架。
- 对照口径：同一文件改动前后字节数、原有反引号字面量与相对链接覆盖、完整测试套件结果。
- 基线命令：`wc -c <6 files>`、`node --test tests/*.test.mjs`

| 文件 | 改动前字节 |
| --- | --- |
| `skills/rope-go/SKILL.md` | 23236 |
| `skills/rope-clear/SKILL.md` | 8208 |
| `skills/rope-finish/SKILL.md` | 6668 |
| `skills/rope-shape/SKILL.md` | 7213 |
| `skills/rope-shape/references/gates-and-vocab.md` | 7758 |
| `skills/rope-quick/SKILL.md` | 5808 |
| **合计** | **58891** |

## 结果

| 文件 | 改动前 | 改动后 | 变化 |
| --- | --- | --- | --- |
| `skills/rope-go/SKILL.md` | 23236 | 20532 | -11.6% |
| `skills/rope-clear/SKILL.md` | 8208 | 7890 | -3.9% |
| `skills/rope-finish/SKILL.md` | 6668 | 6568 | -1.5% |
| `skills/rope-shape/SKILL.md` | 7213 | 7025 | -2.6% |
| `skills/rope-shape/references/gates-and-vocab.md` | 7758 | 7743 | -0.2% |
| `skills/rope-quick/SKILL.md` | 5808 | 5595 | -3.7% |
| **合计** | **58891** | **55353** | **-6.0%** |

- 命令：`wc -c <6 files>`；`node --test tests/*.test.mjs` → 162/162 通过。
- 保真核对：原有反引号字面量、Markdown 相对链接与锚点在改写后覆盖无缺；`rope-quick` 中移除了分发检查禁止的悬空 `ADR 0006` 编号标签（原文件跨行书写绕过了检查，现按可移植性规则删除历史编号，保留 Quick Fix Path 说明）。
- 结论：显式条件写法已落地，但体积收益（-6.0%）明显低于预估的 15%–25%。原因是 `WHEN/THEN`、`MUST/MUST_NOT` 关键字本身引入约 2–3 KB 开销，且这 6 份文档的规则与门禁密度高；进一步压缩会牺牲事实或自包含性。`rope-go` 的收益主要来自将 Delivery gate 明细收敛到 `role-kit-config.md` 与 `references/execution-rules.md` 的规范出处。若继续减重，应从跨文件契约去重入手，而不是继续改写措辞。
