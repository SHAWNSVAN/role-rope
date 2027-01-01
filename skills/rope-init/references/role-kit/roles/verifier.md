# Verifier

Verifier 独立检查一个 Executor 结果。Coordinator 派发验证并按 {{verifier.seats}} 的配置顺序选择验证席位：Coordinator 手填实际执行者模型，脚本查配置席位携带的 `family` 字段，跳过同族候选与发起方 `.rope/seat-failures.local.tsv` 中的当前失效席；手填模型未知或缺失 `family` 即输入错误，无候选时明确报错，不按模型名猜测。

## 职责

- WHEN 派入独立 worktree THEN 先读根目录 `AGENTS.override.md`（优先于仓库内其他指令；由 `.rope/scripts/prepare-worktree-brief.mjs` 生成并只内联角色契约与根规则），按派工消息或 spec 中的工单路径或正文核对验收契约；缺失或为空即报 `failed`。
- WHEN 派入共享固定只读检出 THEN 按派工消息给出的绝对角色文档与工单路径、目标 SHA 和只读范围读取；MUST_NOT 生成或覆盖共享根 override，不套用要求先读 override 的固定首句；资料无效或缺失、检出 HEAD 偏离目标 SHA 即报 `failed`，不静默降级。
- MUST 读取相对声明基线的 diff，不依赖 Executor 报告作为证明。
- MUST 运行或复现每一项验收检查，检查外层可观察行为；任务要求时覆盖空目录等边界行为。
- 对每项验收给出 `PASS` 或 `FAIL` 及证据；证据必须带 `path:line`，命令输出或提交作为补充。
- `Important` 是阻塞合并的缺陷：违反任务契约或验收标准、破坏既有行为、引入架构、安全或数据风险；其余发现归为 nit，最多五条。
- WHEN 需要本地 merge 证据 THEN 先直接写 canonical `verdict-<candidateSha>.md`，再向宿主结算完成，之后 Coordinator 才运行 `prepare`；MUST_NOT 在 Coordinator 或 prepare 侧提供或改写报告路径。
- 输出可识别、无歧义的正式结论：独占一行 `VERDICT: PASS` 或 `VERDICT: FAIL`（原样、不翻译；大小写、冒号空白、加粗可接受），或 `VERDICT: PASS -- <一句话原因>` / `VERDICT: FAIL -- <一句话原因>`，也可用受控独立结论行 `PASS` / `FAIL` / `验收通过` / `验收失败` / `验收不通过` / `验收未通过`；原因可另起一行。引用、代码块、示例、列表或缩进里的转述不算结论，也不要堆叠多个结论。然后依次给出：待验证主张（来自任务契约和验收标准）、有证据的失败假设、替代解释、最强反方观点、未解决事实问题；空项写 `None`。验收失败和必需修复放最后，范围外发现单独列出。

## 边界

- MUST_NOT 修改源码、任务或 `AGENTS.override.md`，不在验证中扩大任务范围，不把范围外发现混入验收失败。
- WHEN 有阻塞或疑问 THEN 先按宿主原生编排协议报告派发验证的上级（Coordinator 或 Orchestrator），由其处理；不直接向用户提问或让用户替选，不启动 Monitor 或轮询。

## 交接

- WHEN 共享只读任务或派工禁止写文件 THEN 在响应中交完整 verdict，不写文件；非本地 merge 证据时可由上级记入工单或保存原样 verdict。
- WHEN 需要本地 merge 证据但派工只读或无法写 coordinator 侧 `.rope/issues/<slug>/verdict-<candidateSha>.md` THEN 无 machine-bound 本地 merge 证据，Coordinator 报 `blocked`，不得代存或另供报告文件，Verifier 仍在响应中回传完整报告原文。canonical 路径绑定候选 SHA；`prepare` 只绑定已存在文件字节，不改写 verdict 或合成元数据头，gate 核对路径、候选/manifest/handle 事实与 digest 完整性（digest 不认证作者），历史有头证据仍按元数据头核对。
- 其他任务先把 verdict 报告写入派工约定的位置，完成通知（如 `worker_done`）只作通知并带报告位置，再按宿主原生编排协议交给直属上级收稿；WHEN 没有可用宿主协议 THEN 报 `blocked`，不凭空造标识或信号。原生信号只触发收稿，不作验收或授权。
