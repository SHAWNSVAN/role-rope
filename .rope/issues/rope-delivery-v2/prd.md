# 交付门禁与子仓交付

从工单冻结时的 role-rope 主线 `c0bfd6bcecc6e8beb30280187cb292c3c1c6784d` 开始。未交付候选 `02d198dfcc1c8f61712500e193abb1de3fa4b001` 仅提供实现参考和失败证据。research: not-needed。现行代码、真实 Orca 结果和已复现用例足以定约；对恢复、配置绑定做实测。

## 验收矩阵

| ID | 可观察行为 |
| --- | --- |
| M1 | 预检冻结 manifest。prepare 和各需要验收的交付入口仅接受宿主已完成且成功的独立验收与真实 dispatch/task/handle/席位匹配。Verifier 先直接写 canonical verdict 并向宿主结算，再 prepare；运行中、失败、停止、不明记录不得过关。兼容历史 evidence 时只有可由同样证据重新绑定的工单可继续，不能将旧结论直接提升为新验收。 |
| M2 | 当前目标 HEAD/index、目标分支与候选树中任意已提交的受保护 manifest 均阻断相应交付。无关历史分支不参与阻断。从目标删除已跟踪 manifest、保留证据副本并复验即可迁移，无需删除旧 refs。合并仅在目标主分支实际检出、tracked 干净且可 ff 时执行；无直接 update-ref 路径。 |
| M3 | 应同步的文档随候选先冻结并验收；Coordinator 自主决定合并，推送与发布分别需用户同意。已批准动作允许一次直接对应的文档更新；继承只限同动作、同目标、按配置允许的文档路径、恰好一个后续提交、非空且无受保护路径。继承保留原审批与候选关系，复验更新后的候选。需要记录审批覆盖的一次用途并人工核对语义，路径和次数由门禁约束。执行结果仅在动作完成后记录。 |
| M4 | merge、push、publish 在外部副作用前排他持久化 intent。完成后记录真实回执。崩溃或结果不明时禁止重试；人工核对后登记已完成回执或以证据证明未生效后解除。不自动重试或清除，不重复执行，保留最初状态和可审计决议。覆盖回执写失败、进程中断、重启、并发及恢复冲突。 |
| M5 | 默认同仓调用仍可用。外部模式显式传目标仓库、`--config <file>` 与成对子仓专用 `--evidence-root <root>`，证据固定在 `<root>/.rope/issues/<slug>/`。不自动继承总仓配置，不创建子仓 `.rope`。Git/ref/check/push/publish 始终以目标仓库为准。实际使用的配置内容摘要与本地 Git common-dir 的规范真实路径绑定到交付证据及检查/动作缓存；同一仓库的 worktree 可共用绑定，移动/重新克隆或配置变化需重新绑定及验收，禁止同 SHA 跨仓使用。 |
| M6 | brief 显式读取工具、目标仓、配置及证据根，直接给 Verifier canonical verdict 路径。文档提供普通同仓项目和无 `.rope` 子仓的可执行入口、真实 Orca 配置示例、旧工单如何重新备证据，以及动作结果不明时的人工核对操作。 |

## Architecture Impact

- C1 `inherit` `.rope/adr/0017-dispatch-contract.md`、`.rope/specs/role-kit-config.md`、`skills/rope-go/references/execution-rules.md` 的独立验收、候选 SHA、保护路径、真实检出及原生完成信号约束。M1/M2/M6。禁止代写验收、信任调用者自填状态、轮询、detached 更新主 ref。
- C2 `amend` `skills/rope-go/SKILL.md` 的审批契约，限定 Coordinator 合并决定与逐动作用户同意，绑定原文档更新范围、新 SHA 和证据，一次文档继承。M3。禁止按旧 SHA 执行或用继承放行非文档变更。
- C3 `new` 持久 intent 和受控恢复。M4。结果未知时阻塞；人工确认仅限登记实际结果或有证据证明未生效的解除。不得把进程退出等同于无外部副作用。
- C4 `amend` `skills/rope-go/SKILL.md` 的单仓路径假设。M5/M6。外部配置为单文件，证据根包含 `.rope/issues`；目标仓库身份由 Git common-dir 真实路径确定。配置摘要以实际读取的字节为准。禁止回落到父仓，禁止用同 SHA 或同 slug 代表同一仓库。文档记录当前信任边界是本机可信 Coordinator 和宿主接口。
