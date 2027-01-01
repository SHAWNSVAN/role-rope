# 角色文档过程块拆分为触发式 skill

## 基线与条件

- Commit: `51d67e4e8333dd962b5e87961d2b518bc413d25d`（工作树含此前显式条件化与大契约去重改动，未提交）
- 目标：Coordinator / Orchestrator / `AGENTS.md` 只保留角色契约与「什么时候用哪个 skill」，把派发、收稿、交付门禁的过程步骤移入按需触发的独立 skill，保证按步骤执行的 agent 缩减后不漏步骤。
- 验收口径：安装后整套 `skills/` 中必须覆盖原角色文档的全部命令、参数、路径、门禁标签与占位符；`node --test tests/*.test.mjs` 全绿。

## 拆分映射

| 触发条件 | 新增 skill | 承接的来源 |
| --- | --- | --- |
| 派发 / 准备工作区 / 选择席位 | `/rope-dispatch` | `AGENTS.md`「多代理流程」工作区、席位派发、宿主协议、worker 释放；`Coordinator`「派发」「手动启动与宿主编排」；`Orchestrator`「派发」 |
| 收到完成/提问/升级信号、收稿对账、恢复 | `/rope-collect` | 三份角色文档的收稿、送达确认、状态核实、恢复与 canonical verdict 所有权 |
| 主分支交付或意图恢复 | `/rope-deliver` | `Coordinator`「合并前 gate」；`Orchestrator`「边界」中的交付约束；命令明细承接 `rope-go/SKILL.md` Delivery gate 与 `role-kit-config.md` |

## 体积对照（角色文档 = 常驻加载；过程 skill = 按需加载）

| 范围 | 拆分前 | 拆分后 | 变化 |
| --- | --- | --- | --- |
| role-kit 常驻（`AGENTS.md` + 4 角色） | 34698 | 21430 | -38.2% |
| 新增触发式 skill（3 个） | 0 | 17041 | +17041 |
| 合计 | 34698 | 38471 | +10.9% |

Coordinator 13307 → 4531（-66.0%），Orchestrator 5554 → 4454（-19.8%），`AGENTS.md` 7751 → 4348（-43.9%）。

## 步骤保真验证

- 命令：`node --test tests/*.test.mjs` → 162/162 通过。
- 对 `HEAD` 的 `AGENTS.md`、`coordinator.md`、`orchestrator.md` 提取全部反引号字面量、`{{...}}` 占位符与门禁/状态标签，与安装后整套 `skills/` 比对：缺失 0 项。角色文档中的占位符与席位声明保留为角色权限，具体执行步骤在触发式 skill 中完整给出。
- 结论：常驻上下文减少 38.2%，过程步骤不丢；总字节小幅上升是步骤从角色契约搬到独立 skill 的正常代价，收益来自渐进加载而非总量下降。
