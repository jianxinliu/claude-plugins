# flow

把每次都要做、又容易忘的工程和思维流程固化成斜杠命令，统一以 `/flow:` 开头。全部是技能（`skills/<命令>/SKILL.md`），没有钩子、不定时运行、不发请求。

| 阶段 | 命令 | 做什么 |
|---|---|---|
| 开工 | `/flow:preflight <任务>` | 同步、确认基线、开 worktree、读规则、查并行工作，三句话对齐，写好 Done when |
| 开工 | `/flow:frame [问题]` | 先不答：列假设并核实、缺的信息、常见错误和事前验尸，只问一个关键问题 |
| 开工 | `/flow:pickup [衔接文档]` | 读 `docs/handoff/`，核对和现状的差异，跑基线，复述后接着干 |
| 开工 | `/flow:blueprint <范围> [视图]` | 用图对齐系统全貌：上下文、架构、数据流、时序、状态机、数据模型、部署、改动前后，节点和连线都从代码取证 |
| 开工 | `/flow:plan [任务\|done]` | 多会话大任务的执行计划 `docs/plans/`：进度、意外发现、决策、假设、回顾 |
| 进行中 | `/flow:checkpoint` | 中途对齐：按进度决定还能不能问（早期问目标、中期只问输入、过半只记假设），查偏题 |
| 进行中 | `/flow:adr <标题>` | 架构决策记录 `docs/adr/`：背景、决定、方案、后果，推翻时标「已取代」不删 |
| 进行中 | `/flow:evidence [结论]` | 逐条核出处，标已证实 / 推断 / 未核实，核对「谁同意了什么」 |
| 进行中 | `/flow:mutate [文件]` | 安全地做变异测试，确认测试真能抓住错误 |
| 完成 | `/flow:done [范围]` | 按完成标准逐项核对，每项附证据，大改动派独立子 agent 复核 |
| 完成 | `/flow:ship [commit\|push\|pr\|merge]` | 检查通过才提交、密钥扫描挡推送、推送前取得同意、squash 合并 |
| 收尾 | `/flow:clean [范围]` | 先看、再问、后删：分支、worktree、临时文件、进程 |
| 收尾 | `/flow:wrap` | 推进到停止点、全量检查、知识落文档、写衔接文档、列清理清单 |
| 知识 | `/flow:lesson [错误]` | 把错写成可执行的规则，合并进已有条目，案例进教训档案 |
| 知识 | `/flow:enforce [规则]` | 把零例外、被违反过的规则改成 hook / deny 规则 / git 钩子，并验证拦得住 |
| 知识 | `/flow:dream [天数] [all]` | 整理全局 / 项目 CLAUDE.md、AGENTS.md、记忆目录，出 diff 等确认 |

所有命令都设了 `disable-model-invocation: true`：只在你输入时运行，模型不会自己触发，每个会话常驻的开销约 300 token（`claude plugin details flow` 可看）。

## 写进项目的文件

| 目录 | 谁写 | 谁读 |
|---|---|---|
| `docs/handoff/<日期>-<主题>.md` | `/flow:wrap` | `/flow:pickup`（最新一份没标「已接手」的） |
| `docs/plans/<主题>.md`（+ 可选 `.features.json`） | `/flow:plan`，`/flow:checkpoint` 记假设，`/flow:wrap` 更新进度 | `/flow:pickup` |
| `docs/adr/<编号>-<标题>.md` | `/flow:adr` | `/flow:pickup`、计划的决策记录 |
| `docs/architecture/<主题>.md`（Mermaid） | `/flow:blueprint`（用户同意时） | 人、后续会话 |

是否提交进仓库由各项目决定，命令写完会问。

## 自带脚本和测试

`/flow:dream` 带两个脚本，放在 `skills/dream/scripts/`：

- `scan_signals.py`：从本机会话记录里找纠正信号，分三类（用户原话、别的会话转来的、助手自我更正），只输出截断后的片段，形似密钥的串换成 `<略>`
- `check_preserved.py`：整理规则后，核对旧文件里的命令、路径还在不在新文件或教训档案里

测试：`python3 -B -I -m unittest discover -s plugins/flow/tests`

## 设计依据

调研结论和出处见 [docs/research.md](docs/research.md)。

## 修改

改完任一 `SKILL.md` 后提升 `.claude-plugin/plugin.json` 的版本号，按仓库 README 的「发布新版本」更新安装。
