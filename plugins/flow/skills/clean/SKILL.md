---
name: clean
description: 安全清理分支、worktree、临时文件、测试数据和后台进程：每项先看清内容和占用，列全清单等用户确认，再单独执行删除。
disable-model-invocation: true
argument-hint: "[要清理的范围]"
---

# 安全清理

范围：$ARGUMENTS（没写就是本会话产生的东西）

原则：**先看、再问、后删**，三步各是独立的命令，不用 `;` 或 `&&` 把检查和删除串在一起。

## 1. 列候选

- 已合并的分支：`git branch --merged origin/main`，远程分支另列。
- worktree：`git worktree list`。
- 本会话写的临时文件、测试数据、日志、备份目录。
- 还在跑的后台进程：用 `ps -eo pid,args | grep '[关]键词'` 精确匹配，不用宽泛的 `pgrep -f`。
- 开发版插件、定时任务、Monitor。

## 2. 逐项看清

每个路径都做两件事，缺一不可：

```bash
ls -R <路径>          # 列全，不接 | head
git ls-files <路径>   # 确认没被跟踪
```

worktree 还要看被忽略的文件（`git worktree remove` 会把它们一起删、不提示）：

```bash
git -C <worktree> status --short --ignored
```

`!!` 开头的路径里有 `.scratch/`、`secrets/`、数据目录、采集结果的，先挪走再说。被 gitignore 的目录恰恰常放不可重来的数据，`git status` 默认看不到。

文件被进程占着时删了也不释放空间，可用空间对不上用 `lsof +L1` 查。

## 3. 列清单等确认

一张表：路径、内容摘要（文件数、大小、有什么）、是否被跟踪、是否有被忽略的文件、谁在用、建议动作（删 / 挪进回收目录 / 保留）。**列全，不截断**。

等用户逐项确认。用户只回一个编号且可能对应多项时，先问清楚。

## 4. 执行

- 能挪就不删：挪进 `~/.Trash/` 或项目的 `.scratch/trash/`。
- 删除远程分支属于远程操作，要用户在本次会话里同意。
- zsh 里变量不分词，批量操作直接写出每个参数；执行后逐项核对输出，确认真的删了、删对了。
- 杀进程先看清 pid，再按 pid 显式 kill。
