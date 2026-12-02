---
name: enforce
description: 把规则文件里「一条例外都不许有」、且被违反过的规则改成工具强制执行（Claude Code 的 hook、权限 deny 规则、git 钩子），造一次违规确认拦得住；反过来，只是偏好的强制项建议删掉。
disable-model-invocation: true
argument-hint: "[规则关键词 | 文件]"
---

# 规则改成强制执行

范围：$ARGUMENTS（没写就扫全局 `~/.claude/CLAUDE.md`、当前项目的 CLAUDE.md 和 AGENTS.md）

写在规则文件里的话，模型可能照做也可能忘；加了强调仍然被违反的规则，说明光靠文字挡不住，应该交给工具执行。

## 1. 找候选

同时满足两条的才算候选：

- **零例外**：违反一次就有实际损失（泄露密钥、提交错文件、删掉数据、推送没检查过的代码）。
- **能机械判断**：从命令文字、文件路径就能判断是否违规，不需要理解意图。

有违反记录的（「又犯」「再次」、带日期的事故描述）排在前面。偏好类（措辞、格式、风格）不强制。

## 2. 选机制

| 机制 | 适合 | 位置 |
|---|---|---|
| 权限 deny 规则 | 某类命令一律不许跑，例如 `git commit -am` | `settings.json` 的 `permissions.deny` |
| PreToolUse hook | 要看命令内容再决定，例如推送前先扫密钥 | `settings.json` 的 `hooks`，脚本放 `~/.claude/hooks/` 或项目 `.claude/hooks/` |
| git 钩子 | 不管谁（人或任何 agent）提交、推送都要拦 | 仓库的 `.git/hooks/` 或 `core.hooksPath` |

修改 `settings.json` 前先加载 update-config 技能，按它的格式写。

## 3. 写 hook 脚本的要求

- 硬性的「一律不许」优先用权限 deny 规则（官方文档也这样建议），要看命令内容再判断的才用 hook。
- PreToolUse hook 从标准输入读 JSON，命令在 `tool_input.command` 里。退出码 2 表示拦下，标准错误的内容会交给模型看；退出码 0 放行。**其他退出码（包括 1）默认不拦截**，脚本出错、超时、起不来时检查就悄悄失效了。两道保险都要上：hook 配置里加 `"onFailure": "block"`（Claude Code 2.1.295 起支持，先 `claude --version` 确认），脚本里也把自身出错转成退出码 2：

```bash
#!/bin/bash
set -uo pipefail
trap 'echo "检查脚本出错，按未通过处理" >&2; exit 2' ERR
cmd=$(jq -r '.tool_input.command // empty')
# 只关心命中的命令，其余直接放行。git 和 push 之间允许全局选项（-C <目录>、-c <配置>、--no-pager），
# git 前允许路径（/usr/bin/git）和环境变量赋值；git log --grep push 这类子命令参数不算。
push_re='(^|[;&|(]|[[:space:]])([^[:space:]]*/)?git([[:space:]]+-[cC][[:space:]]+[^[:space:]]+|[[:space:]]+--[^[:space:]]+)*[[:space:]]+push([[:space:]]|$)'
printf '%s' "$cmd" | grep -qE "$push_re" || exit 0
# …具体检查，不通过时：echo "原因和修法" >&2; exit 2
exit 0
```

- matcher 尽量窄（只匹配 `Bash`，能用 `if` 字段按权限规则语法再收窄更好，例如 `"Bash(git push *)"`），脚本开头再判断一次是不是关心的命令，其余立刻放行，避免拖慢每次调用。
- 注意命令可能写成 `cd x && git push`、`FOO=1 git push`、`git -C <worktree> push`（worktree 里的标准写法）、`/usr/bin/git push`，脚本里的匹配要覆盖这些写法，并在第 5 步逐一验证；deny 规则会分别检查每个子命令。
- 拦下时的提示写清楚为什么拦、怎么改，模型才能自己修正。
- 命中时不在提示里复述密钥内容，只给文件和行号。

## 4. 给用户确认

`settings.json`、`~/.claude/hooks/`、git 钩子都是用户级或仓库级配置，改之前必须让用户确认。给出：

- 每条候选：原规则文字、违反记录、选的机制、具体改动（完整 diff 或脚本全文）。
- 会不会误拦正常操作，举一个会被放行的正常命令。

## 5. 验证拦得住

用户确认、写入后，不做真的违规操作，而是把模拟输入喂给脚本：

```bash
for c in 'git push origin main' 'cd x && git push' 'git -C ../wt push origin x' '/usr/bin/git push' 'FOO=1 git push'; do
  printf '{"tool_input":{"command":"%s"}}' "$c" | ~/.claude/hooks/<脚本> 2>/dev/null; echo "退出码 $?（应为 2）：$c"
done
for c in 'git status' 'git log --grep push' 'echo git pushed'; do
  printf '{"tool_input":{"command":"%s"}}' "$c" | ~/.claude/hooks/<脚本> 2>/dev/null; echo "退出码 $?（应为 0）：$c"
done
```

再把脚本里依赖的命令故意弄错一次（例如临时改错 `jq` 的路径），确认脚本出错时也是 2，然后改回（改回后 `git diff` 或重新读一遍确认原样）。

直接改 `settings.json` 里的 hooks 一般会被自动加载，不用重启；用 `/hooks` 菜单可以看当前加载了哪些。deny 规则写进去后，在会话里试一条会被拦的无害命令（例如 deny 了 `git commit -am` 就在临时目录里试），确认被拒。

## 6. 反向清理

已有的 hook / deny 规则里，只是偏好、经常误拦、被频繁手动放行的，列出来建议删掉或放宽。

## 7. 回写规则文件

强制执行生效后，规则文件里对应的长段落可以缩成一行「已由 <机制> 强制执行，见 <路径>」，案例移进教训档案。这一步属于 `/flow:dream` 的工作，这里只列建议。
