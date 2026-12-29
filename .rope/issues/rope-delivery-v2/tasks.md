# Slices

Execution mode: worktree (Orca local managed worktree verified). 三片按依赖顺序交付，共享 gate 文件不得并行写。每片保留可单测的实现，汇总后对同一 SHA 独立验收。

| 切片 | Blocked by | 交付、约束及证据 |
| --- | --- | --- |
| S1 验收与目标工作树 | none | M1/M2, C1。真实 Orca worker-show 样本和反例、全交付入口 manifest 检查、无关 refs 迁移、实际主检出 ff-only。基于主线修改门禁、相关配置/文档和聚焦回归。 |
| S2 审批与动作恢复 | S1 | M3/M4, C2/C3。单动作单次文档继承、变更后复验、动作前 intent、人工核对结果的恢复入口与回归。基于 S1 修改门禁及相应文档、测试。 |
| S3 子仓集中交付 | S2 | M5/M6, C4。显式配置与证据路径和身份，串起全部需读写交付证据的命令及已发布的 brief 脚本，两个独立仓库双向隔离。修改 gate、brief 接线、配置示例、使用文档和测试。若总仓 wrapper 是独立消费者，明确源码归属并另用对应仓的隔离 worktree落地必要接线，分仓验证。 |

- 起点检查：每片读取 PRD、E2E、相关现行契约和上片回执；既有未发布候选不得直接交付。修复回归先红后绿。所有写入在独立 worktree，真实合并、推送、发布不属于 Executor 授权。
- 沿用原生完成信号、冻结 manifest、独立 task publication review 和最终准确 SHA 验收。超出契约的争议或连续三轮不解由 Coordinator 停止并收口。
