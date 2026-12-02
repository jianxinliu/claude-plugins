# 设计依据（2026-12-02 调研）

命令里写进去的做法和它们的出处。把握：高 = 打开原文核过；中 = 只看了摘要或页面无日期。

## dreaming：整理记忆

| 结论 | 用在 | 出处 | 把握 |
|---|---|---|---|
| 空闲时回看会话记录，拿原始记录纠正笔记里的错，合并重复，要点提到顶层、细节下沉并留链接 | dream | Anthropic，[The components of agent memory](https://www.anthropic.com/research/components-of-agent-memory)，2026-11-06 | 高 |
| 每次都加载的那一层要小，指令越长越不容易被照做 | dream | 同上 | 高 |
| 只告诉模型记忆的用途、不规定怎么记，效果更好；强制「只记失败」让 Opus 5 的提升少了 0.234 | lesson（写规则而不是写格式） | 同上 | 高 |
| Claude Code 的 Auto Dream 只整理记忆目录，不碰 CLAUDE.md；是第三方从程序里逆向出来的，官方没有文档 | dream 的范围 | [SFEIR](https://institute.sfeir.com/en/articles/claude-code-dream-auto-dream-memory-consolidation/) | 中 |

## 人与 agent 对齐

| 结论 | 用在 | 出处 | 把握 |
|---|---|---|---|
| 目标类澄清过了执行进度约 10% 就几乎没用；过半后再问任何问题，比从不问还差；当前前沿模型都没在最佳时间窗内提问 | frame、preflight | [arXiv 2605.07937](https://arxiv.org/abs/2605.07937)，2026-05-08，6000 多次运行 | 高 |
| 记忆越完整的 agent，越容易把用户没回应过的提议当成用户指令执行；显式记录共识状态（已接受 / 未确认 / 已修改 / 限定范围）可以改善 | evidence、wrap、pickup | [arXiv 2610.18684](https://arxiv.org/abs/2610.18684)，2026-10-13 | 高 |
| 只问答案会改变做法、且用户答得出的问题 | frame | CLARITI（ICML 2026）、SAGE-Agent（ACL Findings 2026） | 中 |
| 把握只用一种形式表达；叠加多种形式让人觉得更清楚，但不提升判断力 | evidence | ScienceDirect S2949882126000587 | 中 |
| 展示出来的把握会放大依赖，对时有益、错时有害 | evidence | Acta Psychologica 2026，S0001691826019323 | 中 |
| 共同基础要对方明确接受才成立，「说过」不等于「对方认可」 | frame、preflight | Clark & Brennan 1991 | 高 |
| 工作记忆约 4 个组块：决策项最多 4 条 | wrap | Cowan 2001 | 高 |
| 不可逆的决定附一句反方意见，能降低过度依赖 | wrap | Guided Reflection，CHI'26 | 中 |
| 交接时接手方复述（I-PASS），医疗差错下降 23% | pickup | Starmer 等，NEJM 2014 | 高 |
| 逐步审批只增加摩擦，关键是看得见进展、改得了方向 | preflight（写明在哪停下来问） | Anthropic，[Measuring AI agent autonomy in practice](https://www.anthropic.com/research/measuring-agent-autonomy)，2026-02-18 | 高 |

## 软件工程

| 结论 | 用在 | 出处 | 把握 |
|---|---|---|---|
| 接手先跑一次端到端冒烟，坏了先修；每次只做一项 | pickup | Anthropic，[Effective harnesses for long-running agents](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents)，2025-11-26 | 高 |
| 自己评自己会偏宽，单独的评估者更容易调严 | done（独立复核） | Anthropic，[Harness design for long-running application development](https://www.anthropic.com/engineering/harness-design-long-running-apps)，2026-03-24 | 高 |
| 完成要附证据（命令和原样输出）；需求不清先写 SPEC.md；规则加了强调仍被忽略就改成 hook；CLAUDE.md 只留代码里读不出来的东西 | done、preflight、lesson、dream | [Claude Code Best practices](https://code.claude.com/docs/en/best-practices)（无日期，现行版） | 高 |
| 任务写成 Goal / Context / Constraints / Done when，Done when 要能判对错 | preflight、frame | [OpenAI Codex Best practices](https://learn.chatgpt.com/guides/best-practices)（无日期） | 中 |
| 执行计划里必填「意外发现」「决策记录」 | wrap 的衔接文档 | [OpenAI ExecPlans](https://developers.openai.com/cookbook/articles/codex_exec_plans)（无日期） | 中 |
| 对每条规则问「删掉它，行为会变吗」 | dream | [OpenAI Custom code review rules](https://developers.openai.com/blog/custom-code-review-rules-for-codex)（无日期） | 中 |
| 嵌套的 AGENTS.md，离被改文件最近的优先 | dream | [agents.md](https://agents.md/) | 高 |
| 免责复盘：影响、处置、根因、预防，修流程不修人 | lesson | [Google SRE Book 第 15 章](https://sre.google/sre-book/postmortem-culture/) | 高 |
| 事前验尸：假设已经失败，最可能是什么原因 | frame | Klein，HBR 2007-09 | 高 |
| 只对 diff 里已覆盖的行做变异，每行一个，只看存活的；每个变更的变异数中位数从 820 降到 7 | mutate | Petrović 等，[Practical Mutation Testing at Scale](https://arxiv.org/abs/2102.11378)，IEEE TSE 2022 | 高 |

## 调研时考虑过、这一版没做成命令的

| 候选 | 做什么 | 出处 |
|---|---|---|
| adr | 架构决策记录：背景、决定、状态、后果，推翻时标「已取代」不删 | Nygard 2011 |
| repro | 修 bug 先写复现测试，确认红再修 | 已并进 preflight / done |
| checkpoint | 执行到约 10% 时自查目标是否还有歧义，过半后只记假设不再问 | arXiv 2605.07937 |
| enforce | 把零例外的规则改成 hook / deny 规则，并造一次违规确认拦得住 | Claude Code Best practices |
| plan | 多会话大任务的持续执行计划（进度、意外发现、决策记录） | OpenAI ExecPlans |
| hold | 被反驳时对照新证据决定维持或改变 | 已并进 evidence 第 5 节 |
