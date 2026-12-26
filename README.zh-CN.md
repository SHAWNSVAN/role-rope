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

任何支持 skills + subagents 的宿主（pi、Claude Code、codex、agy……）都能用；
`rope-harness-presets` 运行时会探测当前宿主的 agent 机制和模型目录，并按该宿主原生格式写叶子预设——不硬编码适配器。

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
   TDD 纪律住在这里，在约定的 seam 上。首次派发前由独立只读 reviewer 核对
   任务文档和待发命令（路径、脚本、参数、cwd、验收/E2E 步骤）；must-fix 发现阻断
   发布，通过结论连同文档哈希记入 `task-review.md`，之后命令/文档变化只做增量
   复审。子代理的问题和阻塞先由派发它的上级解决，只有用户专属授权或真正需要用户
   决定的事项才升级。
4. **评审（只一次）**——全部切片完成后，两个从没看过施工的只读评审叶子并发：
   规范扫描器扫 diff 的规范与坏味道，行为评审员对着行为矩阵走整体 diff。
   阻塞发现走一份修正简报；只要阻塞集合在缩小就继续修，第一轮没有缩小就触发
   人工升级停止。然后是 **E2E 验收**：
   runner 叶子把产品真启动起来，一个叶子走一条用户旅程，每个必过项
   要么拿到证据，要么你明确豁免。
5. **收尾**——finish 先跑一道薄文书门（评审记录在案、E2E 终态、树干净），
   再关闭 issue 并把架构文档更新送回各自的家。

诊断已经做完了的小修？全部跳过：`rope-quick` 单人快道——最近的 seam 上
红→绿、一页记录、四条停止线退回完整管线。

## 有什么不一样

| 想法 | 换来什么 |
| --- | --- |
| **依赖图回答问题，不靠感觉** | 串行还是并行在切片*之后*由 `Blocked by` 边决定，带数字。零依赖的"河流"会作为拆分建议提给你。 |
| **切片就绪 + worktree** | 宿主能隔离派生时，切片前置一合并就开跑——依赖图本身就是调度器，没有波次栅栏；一条 `worktree-setup` 声明让新副本秒变可测。 |
| **契约便签** | 你确认 3–5 条可观察的要点，而不是读一份 PRD。便签是行为契约的人类投影——不是第二份契约。 |
| **新脑子铁律** | 每个切片装得下一个干净上下文窗口。超尺寸切片在 shape 当场重裁；重裁会扭弯需求就回炉 grill。 |
| **一次评审、新眼睛** | 片级评审只看得见片级问题。杀死 issue 的那几类失败——跨切片冲突、规格可观察缺口、fixture 与产品的漂移——只在整体 diff 上显形。预算花在那里。 |
| **任务发布前审核** | 任务包派发前，独立只读 reviewer 核对命令、路径和验收步骤；must-fix 阻断发布，通过后的文档哈希让后续派发复用未变更文档、只对变更做增量复审。 |
| **真实入口走查** | fixture 全绿不等于产品为真。评审通过后，专职 runner 叶子把产品启动起来——浏览器、CLI 或 API，项目发布什么就用什么——一人一条用户旅程。 |
| **调查地图** | 一行一事实，带路径和日期。叶子不再重复找同一批代码（我们的实测里，大切片 56–71% 的工具调用在找路）。 |
| **架构连续性** | 每个 issue 对它碰到的每条 ADR 记录处置——继承、扩展、取代——从不清无声。叶子按引用拿到约束束。 |
| **薄 verify** | 只查文书。它从不重审代码；它检查门真的关上了。 |

## 思路变迁

- **2026-06-27 · ADR 0001**——verify 从 go 中拆出成为独立门；父/叶角色命名。
- **2026-08-05 · ADR 0002**——决策有了处置方式；issue 对已记录架构继承、扩展或取代，绝不无声。
- **2026-08-11 · ADR 0003**——第一次并行：可选的"dynamic 模式"，文件所有权不相交。（后被取代。）
- **2026-08-17 · ADR 0004**——评审分级 per-slice/batch；叶子简报有了硬预算（≤60 行、白名单）。
- **2026-08-19 · ADR 0005/0006**——人类确认的是契约便签而不是 PRD；小修有了单人快道。
- **2026-08-22 · ADR 0007**——一个 7.5 小时全绿的会话交付了坏产品。执行改为依赖图驱动；评审收敛为一次"新眼睛 + 真实入口"；verify 变薄。
- **2026-08-23 · ADR 0008**——切片就绪 worktree：切片前置一合并就派发；串行合并队列与仓库级 `worktree-setup`。
- **2026-08-24 · ADR 0009**——ticket-TDD / issue-BDD 分层、tracer 切片、矩阵作为行为规格。
- **2026-08-24 · ADR 0010**——期末评审拆成两个并行叶子：规范扫描器 + 行为评审员。
- **2026-08-27 · ADR 0011**——边分类与验收门；E2E 只验证真实环境行为。
- **2026-09-01 · ADR 0012**——worktree 能力下 file-overlap 边完全降级；setup 成为无条件步骤。
- **2026-09-02 · ADR 0013**——按影响选择测试，全量套件保持 issue 级门。
- **2026-09-08 · ADR 0014**——脚本驱动工作流模式（后被取代）。
- **2026-09-23 · ADR 0015**——代码评审通过后由专职 E2E runner 叶子验收。
- **2026-09-23 · ADR 0016**——脚本驱动的"dynamic workflow"实验退役；父会话
  Agent 派发成为唯一执行形态，skill 收缩为单一路径。
- **2026-09-29 · ADR 0017**——派发成为契约：grill 分层调研下限（shape 兜底）、
  brief 即契约的叶子返回与未知项纪律、必须派发 + 并行 E2E 旅程、go/E2E 期间父会话
  不写代码、每轮 crystallize、窄优先切片；explore 预设思考升到 medium。

## 安装

```bash
# 私有仓库：使用已认证的 git/HTTPS 会话
# 装进默认 agent 技能目录
npx git+https://github.com/SHAWNSVAN/role-rope.git add

# 或装进项目本地
npx git+https://github.com/SHAWNSVAN/role-rope.git add --target ./.agents/skills
```

本私有 fork 源自 [WufeiHalf/rope](https://github.com/WufeiHalf/rope)，将四角色模板
kit 打包进 `rope-init`。

然后在你要管理的仓库里：

```bash
rope-init        # 搭起 .rope/、探测宿主预设、选席位/模型，再渲染角色 kit
```

`rope-init` 会先探测已安装宿主并展示内置 dispatch 预设及 agent/模型/强度候选。
你只需选择 dispatch 宿主预设与 executor/orchestrator/verifier 席位的
host/model/thinking；所选预设自动填好 `command`、`promptPrefix`、
`closeCommand`、`resumeCommand`，`dispatch.agent` 跟随 `executor.host`。这些值与
`agents` 一起写入 `.rope/config.json`（保留已有值，只补缺失字段）；无已知预设或
选择 custom 时才走高级分支询问最少必要字段，`resumeCommand: "none"` 表示宿主未
提供恢复命令。随后渲染 `.rope/roles/{coordinator,orchestrator,executor,verifier}.md`，
安装 `.rope/scripts/delivery-gate.mjs` 与 `.rope/scripts/agent-monitor.mjs`
（均来自 `rope-go`）以及 `.rope/scripts/prepare-worktree-brief.mjs`，再把角色块合入 `AGENTS.md`；仅在
`AGENTS.md` 不存在且只有 `CLAUDE.md` 时改 `CLAUDE.md`，保留 `## Rope`、已有规则
和自定义内容；重复执行幂等，角色模板不含任何模型、宿主、强度、席位顺序或派发
默认值。

worktree override 文件名固定为 worktree 根的 `AGENTS.override.md`：

```bash
node .rope/scripts/prepare-worktree-brief.mjs <worktree> <role> <issue-file> [base]
```

Coordinator 默认直接派发 Executor，多个独立任务直接并行；只在需要持续依赖
决策、返工恢复、反复 checkpoint 或隔离大量中间上下文时增加 Orchestrator 席位。
明确的纯只读任务（含只读审查）可共享固定稳定的检出：派工消息带绝对角色与工单
路径、目标 SHA 和只读范围，不生成或覆盖共享根 override，不套用要求先读 override
的固定首句。写入或可能产生副作用的任务使用独立 worktree，宿主无法隔离时阻塞。

生成规则、角色权责、只读共享派工、缺失/为空处理与旧配置兼容见
[role-kit 配置参考](skills/rope-init/references/role-kit-config.md)。

issue 包首次派发前，`rope-go` 要求独立只读 reviewer 审核任务文档中的命令、路径和
验收步骤；must-fix 发现阻断发布，通过记录连同文档哈希写入
`.rope/issues/<slug>/task-review.md`，之后变更只做增量复审。契约见
[execution rules](skills/rope-go/references/execution-rules.md)。

主分支交付经 `.rope/scripts/delivery-gate.mjs`（`merge`、`push`、`publish`、
`dry-run`），凭 Coordinator 在用户同意后写的审批证据执行；feature 分支不走此
闸门。配置键、审批结构与命令契约见同一份
[role-kit 配置参考](skills/rope-init/references/role-kit-config.md)。

可选，每台机器或模型目录变化时跑一次：

```bash
rope-harness-presets   # 为你的宿主写 rope-* 叶子预设
```

预设缺失从不阻塞——go/verify 软降级并记录在案。

可选观察者（针对已登记批次）：

```bash
node .rope/scripts/agent-monitor.mjs --spec <file>
```

它轮询报告路径与已登记会话，把一个窗口内的结果合并成一条通知，失联会话单独报告，
通知永远不当作验收。规格与行为见
[agent-monitor 参考](skills/rope-go/references/agent-monitor.md)。

全局和项目目标都安装完整技能集及共享运行说明；跨 skill 引用相对于
实际加载的 skill 解析，不依赖业务仓库里的 `.rope/`。只更新 CLI 不会刷新
已复制的 skill，需对目标目录显式执行 `add`；同名副本冲突时先确认宿主加载路径。

## 技能清单

| 技能 | 职责 |
| --- | --- |
| `rope-init` | 在目标仓库搭起 `.rope/`，探测宿主预设、选席位/模型，渲染合入四角色 kit |
| `rope-grill` | 大白话需求访谈；决定落进持久文档 |
| `rope-shape` | issue 包：PRD + 契约便签、切片、矩阵、E2E、读依赖图 |
| `rope-go` | 任务文档发布前审核、切片派发与串行合并队列、调查地图、seam 上的 TDD、一次双轴评审 + E2E 验收、可选 agent monitor |
| `rope-finish` | 先跑薄文书门，再关闭 issue、路由架构文档更新 |
| `rope-summary` | 事后把可复用契约/经验沉进 `.rope/` |
| `rope-clear` | 按确认批次整理文档、迁移旧版 `.rope` 布局，保留正式决策历史 |
| `rope-quick` | 单人快修道，四条停止线退回管线 |
| `rope-harness-presets` | 把叶子角色绑到宿主原生预设 |

## `.rope/` 布局

```text
.rope/
  GLOSSARY.md       # 词汇表 / 项目语言
  routes.md         # 导航地图
  adr/              # 架构决策记录
  research/         # 已验证的内部/外部事实
  specs/            # 架构契约
  roles/            # 已安装角色契约
  scripts/          # 已安装 delivery-gate.mjs、agent-monitor.mjs、prepare-worktree-brief.mjs
  issues/<slug>/
    prd.md          # 契约、矩阵来源、约束束
    tasks.md        # 切片 + 状态 + 评审结论
    manifest.json   # 冻结的 config / acceptance manifest
    e2e.md          # 分类过的端到端计划
    map.md          # 调查事实，一行一条
    task-review.md  # 任务文档发布前审核结论 + 审核文档哈希
    verify.md       # 文书轮次
    quick.md        # 快道记录（rope-quick）
    evidence/       # 使用时的 E2E 启动日志与验证产物
    dispatch.json / approval.json / verdict-<candidateSha>.md / waivers.json  # delivery-gate 证据
```

已有的 `.rope/CONTEXT.md` 在迁移前仍可读取；执行 `rope-clear` 按批次迁移到
`.rope/GLOSSARY.md` 并修复有效引用。`rope-init` 保留已有知识，不创建第二份词汇表。

## 开发

```bash
npm run test:all                 # 全量测试
npm run test:gate                # delivery-gate 测试
node bin/rope.js --help          # CLI 用法
python3 /path/to/skill-creator/scripts/quick_validate.py skills/rope-init
```

---

<div align="center">

**Agent 会忘。Rope 记住——并且检查。**

</div>
