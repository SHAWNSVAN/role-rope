# 两份大契约跨文件去重对照

## 基线与条件

- Commit: `51d67e4e8333dd962b5e87961d2b518bc413d25d`（工作树另含已完成的 role-kit 与高收益组显式条件化改动，未提交）
- 目标：把 `execution-rules.md` 中重复的 Delivery gate 明细收敛到规范出处 `role-kit-config.md`，**保证按步骤执行的 agent 缩减后不漏步骤**。
- 规范出处判定：`.rope/specs/role-kit-config.md` 明确声明 `skills/rope-init/references/role-kit-config.md` 为 canonical contract；两份技能随 `rope add` 一同安装，跨文件引用在目标项目中有效。
- 保留在 `execution-rules.md` 的 go 独有内容：verify-on-deck 调度、交付命令执行顺序、summary-only 消费与 `merge --check-only` 迁移、`dispatch.json` / 审批 / verdict 证据文件格式与 H1 校验细节。
- 收敛到 `role-kit-config.md` 的内容：外部子仓库明细、逐命令参数与门禁标签、审批继承细则、action intent 与恢复细则；删改处均留下带锚点的精确引用和步骤顺序清单。

| 文件 | 改动前 | 改动后 | 变化 |
| --- | --- | --- | --- |
| `skills/rope-go/references/execution-rules.md` | 60418 | 49213 | -18.5% |
| `skills/rope-init/references/role-kit-config.md` | 58154 | 58154 | 0 |
| **合计** | **118572** | **107367** | **-9.5%** |

## 步骤保真验证

- 命令：`node --test tests/*.test.mjs` → 162/162 通过。
- 提取 `HEAD:execution-rules.md` Delivery gate 章节（172–479 行）的全部反引号字面量与门禁标签（162 项），与安装后整套 `skills/` 文本比对：无步骤、命令或门禁标签丢失；5 项字面量写法差异均为规范出处的等价表达（`git -C <target> rev-parse --git-common-dir`、`attempt-2`、`git push` 跨行、`EVIDENCE` 显式提示、`FAIL APPROVAL` 非脚本实际输出标签）。
- 此前 11 份显式条件化文档的步骤令牌同样逐项核对：角色文档中被合并的规则均以 `AGENTS.md`「多代理流程」等精确章节引用承接，无孤立步骤。

## 结论

跨文件契约去重在步骤不丢失的前提下减少 11,205 字节。剩余重复多为不同受众（go 执行者 vs 角色配置）对同一门禁的独立叙述，继续合并会迫使执行 agent 频繁跳转或损失自包含性，不再压缩。
