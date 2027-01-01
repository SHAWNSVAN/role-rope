# 移除行动意图状态机与审批继承的对照

## 基线与条件

- 基线 commit：`7f8f050`（lean/main）
- 变更：从 `delivery-gate.mjs` 移除 action intent / receipt / resolution 三文件状态机、`record-receipt` / `release-intent` 恢复命令、一次性审批继承（`inheritsFrom` / `docPaths` / `approval-override-*`）；保留主分支验收 G1/G2/G3/G4/H1/BINDING、显式用户同意、精确 SHA 与 fast-forward 合并。
- 理由：push/publish 的真实结果可从远端与 tag 查证；继承机制是为「跟进文档 commit 也要重走授权」打的补丁。删除前 quantified 为约 1,128 行，实测删除 1,260 行脚本。

## 命令

- `node --test tests/*.test.mjs`
- `node --test --test-reporter=tap tests/s2-delivery-actions.test.mjs tests/s3-child-delivery.test.mjs tests/experiment-e234.test.mjs`
- `node experiments/s3-child-delivery/e4-child.mjs`

## 结果

| 项 | 改前 | 改后 | 变化 |
| --- | --- | --- | --- |
| `delivery-gate.mjs` | 4,537 行 / 184,699 B | 3,277 行 / 128,201 B | -1,260 行 / -30.6% |
| `role-kit-config.md` | 946 行 / 57,887 B | 829 行 / 50,056 B | -117 行 / -13.5% |
| `rope-go/SKILL.md` | 20,532 B | 18,477 B | -10.0% |
| `rope-deliver/SKILL.md` | 5,057 B | 4,528 B | -10.5% |
| 测试数 | 162 | 152 | -10（7 个 s2 继承/恢复、1 个 s3 恢复绑定、2 个 E2/E3 中断实验） |
| 全套测试 | 162/162 | 152/152 | 通过 |

E4 外部子仓库实验：`19 passed, 7 rejected`，退出 0。历史实验输出（`experiments/e234-parallel-speedup/results/*.json`）保留未改；`experiment-e234.test.mjs` 改为校验 E4 现行报告契约。

## 结论

移除的 1,260 行脚本对应约 7.8 KB 契约文档，文档剩余 50 KB 主要是现行验收、prepare/verdict 与外部仓库绑定，不是这次要砍的机制。继续减重需另行处理 verdict 历史分支、G1 二次 projectCheck 绑定、重复 live check 与外部仓库绑定。
