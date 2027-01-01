<div align="center">

# Rope

**盘问。塑形。出发。**

[English](README.md) · **简体中文**

一套仓库本地的 agent 编码技能挂具（skill harness）——规格驱动、依赖图驱动，
并且对"做完了"三个字诚实。

</div>

---

## Rope 是什么

Rope 是一组小技能 + 一个 `.rope/` 知识层，把一个含混的功能需求变成交付了的、
验证过的工作。它存在，是因为 agent 会话总以两种方式翻车：**长会话漂移**
（三小时前定的决定，agent 已经忘了）和**全绿管线腐烂**（测试全过、产品还是坏的
——没人真的把它启动起来过）。

Rope 对这两件事各有一手：持久知识落在文件里而不是聊天记录里；重活跑在
全新上下文的叶子 worker 里，由一个精简的父会话编排；而任何东西想被叫做
"做完了"，都得先过一个**新眼睛**评审——它从没看过施工过程，会把**真实入口**
当用户一样走一遍。

任何支持 skills + subagents 的宿主（pi、codex、agy……）都能用。
`rope-init` 会安装由 `.rope/config.json` 驱动的四角色套件（Coordinator、
Orchestrator、Executor、Verifier）；它检测已安装的派发宿主预设（当前为 Orca），
否则退回显式自定义配置。

## 工作方式

一个 issue，一个父会话，五个动作：

1. **盘问（grill）**——用大白话把行为和架构在规划*之前*聊清楚。决定立刻落进
   `.rope/` 文档；聊天被当作易挥发物。
2. **塑形（shape）**——需求变成 issue 包：带**契约便签**（3–5 条可观察结果）的
   PRD、按"一个新脑子装得下"裁切的垂直切片、行为矩阵。然后 shape **读依赖图**
   ——河流、尺寸、数字——只问你一个执行问题。
3. **出发（go）**——宿主支持隔离时按**切片就绪**调度：切片的前置一合并，就从
   最新 HEAD 切出自己的 worktree 开跑，没有波次栅栏，串行合并队列逐个落地；
   否则退波次模式（同波不相交文件）。叶子靠共享的调查**地图**定向，逐片提交。
   TDD 纪律住在这里，在约定的 seam 上。首次派发前，由独立只读评审检查任务
   文档、命令、路径和验收步骤；must-fix 阻断派发，结论与受审文档哈希记录在
   `<issue>/task-review.md`，未变化时复用，变化后只做增量复审。
4. **评审（只一次）**——全部切片完成后，两个从没看过施工的只读评审叶子并发：
   规范扫描器扫 diff 的规范与坏味道，行为评审员对着行为矩阵走整体 diff。
   阻塞发现走一份修正简报；每轮只要还在缩小阻塞集就继续，第一个不再缩小的
   轮次就停下来问你。然后是 **E2E 验收**：
   runner 叶子把产品真启动起来，一个叶子走一条用户旅程，每个必过项
   要么拿到证据，要么你明确豁免。
5. **收尾**——finish 先跑一道薄文书门（评审记录在案、E2E 终态、树干净），
   再关闭 issue 并把架构文档更新送回各自的家。

诊断已经做完了的小修？全部跳过：`rope-quick` 单人快道——最近的 seam 上
红→绿、一页记录、四条停止线退回完整管线。

安装的角色套件把职责落到明处：Coordinator 是默认的面向用户席位；只有 campaign
需要持续依赖决策、返工恢复、反复 checkpoint 或隔离大量上下文时才加 Orchestrator；
写入任务在独立 worktree 里执行，并带有生成的 `AGENTS.override.md`（只读任务可
共享固定检出）。主分支的 merge、push、publish 都走 `.rope/scripts/delivery-gate.mjs`
——只针对配置的主分支；只有 merge 要求 fast-forward，合并、推送、发布主分支前
取得用户同意。Coordinator 每个动作只调用一次门，只读具名 PASS/FAIL 摘要，不在
正常流程手算复检，也不在自己的会话里轮询长时间等待。收稿使用配置宿主的原生编排信号（完成、提问、升级、停止）；信号只触发收稿
或上级决定，从不授予验收或授权。Rope 不运行 Monitor 或轮询观察器。Orca 预设使用原生
编排完成受管 worker 的启动、释放和续接，不启动宿主自带的编排技能来替代 Rope。

没有自己的 `.rope/` 的子仓，可以由 Coordinator 显式传目标仓库、单配置文件与成对子仓证据根走外部模式；证据只落在管理目录，子仓不写 Rope 文件，仓库与配置身份绑定到证据及交付动作缓存。发行版 brief 脚本接收同样的显式参数并直接给出 Verifier 的规范 verdict 路径。可执行入口、绑定规则、旧证据重新备证据和人工恢复步骤见 role-kit 配置参考。

## 有什么不一样

| 想法 | 换来什么 |
| --- | --- |
| **依赖图回答问题，不靠感觉** | 串行还是并行在切片*之后*由 `Blocked by` 边决定，带数字。零依赖的"河流"会作为拆分建议提给你。 |
| **切片就绪 + worktree** | 宿主能隔离派生时，切片前置一合并就开跑——依赖图本身就是调度器，没有波次栅栏；一条 `worktree-setup` 声明让新副本秒变可测。 |
| **契约便签** | 你确认 3–5 条可观察的要点，而不是读一份 PRD。便签是行为契约的人类投影——不是第二份契约。 |
| **新脑子铁律** | 每个切片装得下一个干净上下文窗口。超尺寸切片在 shape 当场重裁；重裁会扭弯需求就回炉 grill。 |
| **一次评审、新眼睛** | 片级评审只看得见片级问题。杀死 issue 的那几类失败——跨切片冲突、规格可观察缺口、fixture 与产品的漂移——只在整体 diff 上显形。预算花在那里。 |
| **真实入口走查** | fixture 全绿不等于产品为真。评审通过后，专职 runner 叶子把产品启动起来——浏览器、CLI 或 API，项目发布什么就用什么——一人一条用户旅程。 |
| **调查地图** | 一行一事实，带路径和日期；被推翻的条目保留 `superseded` 旧行，并追加带日期、复查者与被取代旧行线索的新行。叶子不再重复找同一批代码。 |
| **架构连续性** | 每个 issue 对它碰到的每条 ADR 记录处置——继承、扩展、取代——从不清无声。叶子按引用拿到约束束。 |
| **薄 verify** | 只查文书。它从不重审代码；它检查门真的关上了。 |
| **配置驱动的角色套件** | `rope-init` 检测宿主预设，把选定的席位、派发和交付设置写进 `.rope/config.json`，并安装 `.rope/roles/` 与项目脚本；模板不固化模型或宿主默认值。 |
| **任务文档发布前评审** | 一次独立只读评审同时核对包就绪字段（架构约束、约束束、Constraint ID 映射、Required-evidence、guard 覆盖）与任务文档、命令、路径和验收步骤；通过后的哈希可复用，变化后只做增量复审。 |
| **主分支交付门** | merge、push、publish 统一走面向配置主分支的 coordinator 侧交付门；只有 merge 要求 fast-forward，合并、推送、发布主分支前取得用户同意。 |
| **原生收稿** | 配置宿主启动受管 worker 并投递完成/提问/升级信号；信号只触发一次收稿对账（`errors: N | completed: M/T`）或上级决定，从不授予验收。中断或响应丢失记为 `unknown`，查清前不重跑有副作用的动作；非主分支内部任务仅在可疑/高风险/重复失败/证据争议时派独立 Verifier。 |

## 思路变迁

- **2026-06-27 · ADR 0001**——verify 从 go 中拆出成为独立门；父/叶角色命名。
- **2026-08-05 · ADR 0002**——决策有了处置方式；issue 对已记录架构继承、扩展或取代，绝不无声。
- **2026-08-11 · ADR 0003**——第一次并行：可选的"dynamic 模式"，文件所有权不相交。（后被取代。）
- **2026-08-17 · ADR 0004**——评审分级 per-slice/batch；叶子简报有了硬预算（≤60 行、白名单）。
- **2026-08-19 · ADR 0005/0006**——人类确认的是契约便签而不是 PRD；小修有了单人快道。
- **2026-08-22 · ADR 0007**——一个 7.5 小时全绿的会话交付了坏产品。执行改为依赖图驱动；评审收敛为一次"新眼睛 + 真实入口"；verify 变薄。
- **2026-09-23 · ADR 0016**——脚本驱动的"dynamic workflow"实验退役；父会话
  Agent 派发成为唯一执行形态，skill 收缩为单一路径。
- **2026-09-29 · ADR 0017**——派发成为契约：grill 阶段研究底线分层（shape 兜底）、
  叶子按简报即契约返回并带未知项纪律、必须派发 + 并行 E2E 旅程、go/E2E 期间父会话
  不写代码、逐轮结晶、窄优先切片；explore 叶子思考强度提升到 medium。
- **2026-12-22 · 角色套件**——`rope-init` 安装四角色工作流（Coordinator、Orchestrator、Executor、Verifier）；配置化席位/派发渲染与宿主预设检测在 2026-12-25 跟上。
- **2026-12-23 · 合并门与许可**——面向主分支合并的 coordinator 侧 merge-only 门落地（静态检查后 fast-forward 合并）；本 fork 采用 MIT + NO CLAUDE 许可（MITNC-1.0）。
- **2026-12-25 · 交付门通用化**——门扩展到 merge、push、publish，授权证据绑定 commit、主分支与发布版本/标签；merge 仍只允许 fast-forward。
- **2026-12-26 · 发布前评审与原生编排**——任务文档加入独立发布前评审并记录到 `task-review.md`；子代理问题先由直属上级处理；Orca worker 派发改用原生编排信号，移除 Monitor。
- **2027-01-01 · 精简契约、未知回执与可选执行/编排风格**——`new` 派发要求 `--worktree` 为真实目录且 `AGENTS.override.md` 存在非空；override 只含规则与角色契约；包就绪合入唯一的发布前评审，`preview` 按需、diagnostics 按触发条件运行、收稿与 Return Gate 合并为一次对账、非主分支 Verifier 条件触发。中断/响应丢失统一记 `unknown`，`map.md` 记录被取代的复查行，评审双数报 `errors: N | completed: M/T`；`rope-init` 可经明确授权为执行者与编排者派工启用 `i-have-adhd` 输出风格（不含 Verifier）。

## 安装

```bash
# 装进默认 agent 技能目录
npx git+https://github.com/SHAWNSVAN/role-rope.git add

# 或装进项目本地
npx git+https://github.com/SHAWNSVAN/role-rope.git add --target ./.agents/skills
```

然后在你要管理的仓库里，调用 `rope-init` 技能搭起 `.rope/`（GLOSSARY、routes、adr、specs……）。

`rope-init` 检测已安装的宿主预设与 agent/model/effort 候选，只读预览项目已有的静态检查、验证命令和入口（不执行检测到的命令），询问派发宿主预设，
以及编程/推理 executor、文本/办公 executor、orchestrator 和非空有序的 verifier 席位（展示预设自动填好的派发值，
并从选定的编程/推理 executor.host 推导 `dispatch.agent`；每个席位带 `harness` 和项目声明的 `family`，按 `harnesses` argv 模板直接启动（选择器不设置也不传递运行超时）并跳过同族或本地失效席；无预设时走显式自定义字段），
再询问是否为执行者与编排者的派工启用 `i-have-adhd` 输出风格（`dispatch.executorSkill`；检测已安装或经授权联网安装到用户确认的目标 harness 技能目录，拒绝或安装失败则不写配置；不含 Verifier），
保留已有配置值和人工定制，预填 `.rope/routes.md` 与 `.rope/config.json` 的检查字段（无检查项目留空），
安装 `.rope/roles/<role>.md` 与
`.rope/scripts/`（`delivery-gate.mjs`、`dispatch-seat.mjs`、`prepare-worktree-brief.mjs`），并把
`## Rope` 入口块合并进 `AGENTS.md`；
`AGENTS.md` 不存在且只有 `CLAUDE.md` 时写入后者。只有已安装的 `delivery-gate.mjs`
干跑通过后才算初始化完成；配置的 `check` 在 init 期间报告为未执行。完整契约见
[role-kit-config.md](skills/rope-init/references/role-kit-config.md)。


全局和项目目标都安装完整技能集、共享运行说明与随附脚本；跨 skill 引用相对于
实际加载的 skill 解析，不依赖业务仓库里的 `.rope/`。只更新 CLI 不会刷新
已复制的 skill，需对目标目录显式执行 `add`；同名副本冲突时先确认宿主加载路径。

## 技能清单

| 技能 | 职责 |
| --- | --- |
| `rope-init` | 搭起 `.rope/`，检测宿主预设、询问可选的 `i-have-adhd` 执行者/编排者输出风格、写 `.rope/config.json`，安装四角色套件与项目脚本 |
| `rope-grill` | 大白话需求访谈；决定落进持久文档 |
| `rope-shape` | issue 包：PRD + 契约便签、切片、矩阵、E2E、读依赖图 |
| `rope-go` | 切片就绪/波次双模执行、调查地图、seam 上的 TDD、合入包就绪的发布前评审、一次双轴评审 + E2E 验收、交付门、带 `unknown` 回执的一次收稿对账 |
| `rope-finish` | 先跑薄文书门，再关闭 issue、路由架构文档更新 |
| `rope-summary` | 事后把可复用契约/经验沉进 `.rope/` |
| `rope-clear` | 按确认批次整理文档、迁移旧版 `.rope` 布局，保留正式决策历史 |
| `rope-quick` | 单人快修道，四条停止线退回管线 |

## `.rope/` 布局

```text
.rope/
  GLOSSARY.md       # 词汇表 / 项目语言
  routes.md         # 导航地图
  config.json       # 席位、派发、交付设置（角色套件）
  roles/            # Coordinator、Orchestrator、Executor、Verifier 契约
  scripts/          # delivery-gate、dispatch-seat、prepare-worktree-brief
  adr/              # 架构决策记录
  research/         # 已验证的内部/外部事实
  specs/            # 架构契约
  issues/<slug>/
    prd.md          # 契约、矩阵来源、约束束
    tasks.md        # 切片 + 状态 + 评审结论
    e2e.md          # 分类过的端到端计划
    manifest.json   # 冻结的判断依据（criteria blob、验收、预算）；rope-quick 豁免
    map.md          # 调查事实，一行一条
    verify.md       # 文书轮次
    task-review.md  # 任务文档发布前评审结论 + 哈希
    quick.md        # 快道记录（rope-quick）
```

已有的 `.rope/CONTEXT.md` 在迁移前仍可读取；执行 `rope-clear` 按批次迁移到
`.rope/GLOSSARY.md` 并修复有效引用。`rope-init` 保留已有知识，不创建第二份词汇表。

## 开发

```bash
node bin/rope.js --help          # CLI 用法
npm run test:all                 # 完整 Node 测试套件
python3 /path/to/skill-creator/scripts/quick_validate.py skills/rope-init
```

## Fork 与许可

本仓库是 [WufeiHalf/rope](https://github.com/WufeiHalf/rope) 的 fork，采用
MIT + NO CLAUDE 许可（MITNC-1.0）分发，禁止 Anthropic 及其关联方使用；详见
[LICENSE](LICENSE)。

---

<div align="center">

**Agent 会忘。Rope 记住——并且检查。**

</div>
