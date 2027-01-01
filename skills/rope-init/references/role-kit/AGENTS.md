# 项目指令

## 开发

- 先找根因，按清楚的输入、输出和状态修改。不要为单个失败案例加特判、调阈值或加兜底。同一模块反复出问题时，重新定义输入、输出和状态后整体重写，不继续叠加条件。重写若超出工单范围，Executor 报 `blocked`，由 Coordinator 确认范围后再派工。
- 先查已有依赖和文档。成熟库能降低复杂度就用，没有明确理由不自行实现。没查过类型定义，不断言库缺少某项能力。
- 过时代码直接删除，不加兼容层或 fallback。默认不写注释；只保留反直觉或容易踩坑的约束、核心不变量和契约。
- 不选明知要返工的方案，也不为尚未出现的需求提前加抽象。临时探索脚本不受此限。
- 修 bug 必须有回归测试。涉及状态核心时说明被破坏的不变量，并覆盖同类输入。
- 判断方法变好、变差或无影响，必须做同条件的端到端基线对照；按项目约定记录 commit、配置、命令和结果，工单引用证据，不另抄细节。

## 文档

- 阶段任务或重要改动达到可交接状态时更新状态文档，让接手者从这页知道当前状态、已验证结果、注意事项和已定待办；建议留在对话里。维护交接文档时读 `rope-clear` 的 Handoff documents 规则及项目约定。
- 状态文档写结论，给出工单、实验或笔记的路径，不重抄细节。调试经过、失败尝试和日志留在 Git 或实验记录里。修订原条目、删掉过时内容，不另建平行文档，也不在末尾不断追加；仍需留存的验收证据保留在工单。
- 规则写现行做法、适用范围，必要时写明理由；决策过程留在 commit、工单或 ADR。碰到单次失败，先看能否修订已有原则；只对特定任务适用的规则写进任务文档。直接写动作，用常用词和项目已有术语。
- 会过时的事实写核验日期，没核验就标“未核验”。长期文档引用代码时写文件和函数，不写行号。
- 修改现有项目指令文档前，先给用户审核差异。

## 提交

- 一个提交对应一件完整的事，不逐句提交。标题写改了什么，正文写为什么改；有放弃过的方案就写明。自己的未推送修正默认在最终验证前并回原提交；已推送的提交不改写。候选 SHA 变了，旧 verdict 不适用，仍按 Rope 的验收流程处理。
- 合并以验证通过为条件；合并、推送、发布主分支前取得用户同意（可提前授权）。

## 多代理流程

- 协调任务前先读 `.rope/roles/coordinator.md`。面向用户的交接与报告格式按 `.rope/roles/coordinator.md`。非计划、深入调研、联网搜索任务通过配置的 `{{dispatch.command}}` 按宿主原生编排派发，不用本地内置子代理工具替代。
- 默认直接派 Executor，独立任务可并行；需要持续依赖决策、返工恢复、反复 checkpoint 或隔离大量中间上下文时，按 Coordinator 契约派 Orchestrator。
- 派发前按 Coordinator 或 Orchestrator 契约选择工作区并准备派工资料：只读任务可用稳定共享检出；写入或可能写入用独立 worktree，先建好 worktree 再运行 `.rope/scripts/prepare-worktree-brief.mjs <worktree> <role> <issue-file>` 生成 `AGENTS.override.md`（`<issue-file>` 正文忽略，override 只含入口规则 + Role contract，不含任务内容或 `Base:`/外部交付元数据），缺失或为空不派发，不用会在写入 brief 前启动 agent 的创建路径。工单正文与元数据由 `--spec-file` 的 spec/brief 或绝对工单路径承载，两者至少其一；元数据按这一行格式照抄填（Verifier 用 `Merge evidence:`，其余省略）：`Base: <sha> | Delivery tool: \`<delivery-gate.mjs>\` | Target repo: \`<repo>\` | Delivery config: \`<config>\` | Evidence root: \`<root>\` | Issue slug: \`<slug>\` | Merge evidence: write the final independent verdict directly to \`<root>/.rope/issues/<slug>/verdict-<sha>.md\` for candidate \`<sha>\`.`。接收方按派工消息先读对应角色与工单。
- 通过 `.rope/scripts/dispatch-seat.mjs dispatch` 按所选席位的 harness argv 模板直接启动；固定角色按 `--role` 查配置席位，Verifier 用 `--role verifier --executor-model <实际执行者模型>` 按配置顺序跳过同族与发起方本地失效席。`--worktree` 传真实目录路径，不用选择器；`--terminal new` 派发前校验目标目录 `AGENTS.override.md` 存在且非空，缺失即报错不启动席位，续派不校验。`preview` 按需运行，仅在要看 `idle-subagents` 空闲列表（handle + 上次标题）或核对 argv 时调用，不是每次必经。`--terminal` 与 `--keep-open` 都是必填，主代理按上下文需要自行判断续派（填上次回执的 handle）或新开（填 `new`）；脚本只查宿主终端表与子代理表，handle 不存在或非空闲即报错，不自动选择、不自动回收；`keep` 保留的终端由协调组在任务线结束时手动释放。失效只记录在发起派工 worktree 的 `.rope/seat-failures.local.tsv`，由人增删行；脚本只读，不自动记录失败、不推断输出、不自动换席。该工具服务预览、新建与续派；直接回复和恢复仍走宿主原生入口。
- 宿主原生完成、提问或升级信号只触发收稿或等待决定，不作验收或授权；派发后等待原生信号，不启动轮询进程。收到完成信号后做一次收稿对账：读报告、记 task/dispatch 标识与路径，同一次对账 Required-evidence 并报 `errors: N | completed: M/T`，缺项直接打回，不再拆成收稿与 Return Gate 两轮。中断、信号终止、超时或宿主响应丢失按 `role-kit-config.md#report-collection` 的三档回执记 `unknown`，有副作用的动作查清前不重跑。非主分支内部任务仅在可疑、高风险、同类重复失败或证据争议时派独立 Verifier；主分支交付仍走 `delivery-gate.mjs` 独立验收，不绕过。宿主派发 worker 的通信、确认、等待与恢复只使用宿主原生注入的编排协议，不复制或硬编码宿主 CLI 命令与参数；手动启动的 Coordinator 没有 worker preamble，读其角色文档（`.rope/roles/coordinator.md`）获取本项目渲染的宿主编排入口；宿主派发 worker 没有可用注入协议，或手动启动的 Coordinator 缺少渲染配置命令实际所需的宿主能力时，报告 `blocked`，不凭空造 task/dispatch 标识或信号。Coordinator 按角色契约在主分支交付前读 `rope-go` 的 Delivery gate 一节，经 `.rope/scripts/delivery-gate.mjs` 执行。
- 子代理的问题先由派发它的上级主代理解决，不直接推给用户；只有用户专属授权或必须由用户决定的问题才升级。首次派发及任务文档中的命令、路径、验收步骤变更后，由独立只读 reviewer 在一次发布前评审中同时核对包就绪字段（架构约束、bundle、Constraint ID 映射、Required-evidence、guard 覆盖）与发布命令、路径、验收步骤、主交付 manifest 冻结、受保护路径；must-fix 未闭环不派发，未变化复用通过记录，变化只做增量复审。常规派发前只做本次 brief 完整性检查，不重复跑完整包就绪门禁。
