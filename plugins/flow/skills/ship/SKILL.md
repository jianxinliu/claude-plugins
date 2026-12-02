---
name: ship
description: 提交、推送、开 PR、合并的固定流程：检查通过才提交，只提交本次的文件，密钥扫描通过才推送，推送和合并前取得同意。
disable-model-invocation: true
argument-hint: "[commit | push | pr | merge]"
---

# 提交与发布

要做到哪一步：$ARGUMENTS（没写就做到「开 PR」为止）

## 1. 前置

- 先按 `/flow:done` 核对，有 ❌ 不往下走。
- 部署、发布有项目自己的流程（`.claude/skills/`、项目 CLAUDE.md）时，按项目的来。
- 「合 main 即自动部署」的仓库，只改注释 / 文档的改动不单独开 PR，攒到下一次功能改动里。

## 2. 提交

- 只 `git add` 本次改的文件，不用 `git commit -a` / `-am`。工作区里有无关改动（本地配置、测试文件）就留着不动。
- 提交以检查通过为条件，检查命令后面不接管道：

```bash
if <检查命令>; then git commit -F <提交信息文件>; fi
```

- 提交信息写「为什么改」，不只是「改了什么」；末尾按系统提示加署名。
- 提交后 `git show --stat HEAD`，核对文件清单只含本次的文件。

## 3. 推送前

- 基线核对：`git merge-base --is-ancestor origin/main HEAD`，不成立先 `git rebase origin/main`，再跑一次检查。要压提交时只对准真正的基线压。
- 新增的测试数据目录在干净检出上也要能过：`git status --short --ignored` 里不能有该提交却被忽略的文件。
- 密钥扫描只看新增的行，并且扫描必须能挡住推送（扫描命令本身出错也算不通过）。规则只认密钥的样子（私钥头、`AKIA…`、`sk-…`、`ghp_…`，或「键 = 带引号的长值」），不认 `token`、`password` 这种普通词，免得说明文字误挡推送。**只输出命中行数，不打印行内容**，避免把密钥原文带进会话记录：

```bash
d=$(mktemp -d)
cat > "$d/patterns.txt" <<'EOF'
-----BEGIN [A-Z ]*PRIVATE KEY-----
AKIA[0-9A-Z]{16}
sk-[A-Za-z0-9_-]{20,}
gh[pousr]_[A-Za-z0-9]{30,}
xox[abp]-[A-Za-z0-9-]{10,}
(password|passwd|secret|token|api[_-]?key)["']?[[:space:]]*[:=][[:space:]]*["'][^"' ]{8,}
EOF
if git diff origin/main...HEAD > "$d/scan.diff"; then
  hits=$(grep '^+' "$d/scan.diff" | grep -v '^+++' | grep -cEf "$d/patterns.txt")
  if [ "$hits" = 0 ]; then echo 扫描通过; else echo "命中 $hits 行，停止"; fi
else
  echo 取 diff 出错，按未通过处理
fi
```

- 只有输出「扫描通过」才推送。命中时用 `git diff origin/main...HEAD --name-only` 逐个文件跑 `grep -cEf`，只报文件和命中数，再请用户自己打开看，不在输出里复述密钥内容。

这类「一条例外都不许有」的检查，长期来看更适合做成 hook 或 git 的 pre-push 钩子，由工具强制执行；项目里还没有时，提一句建议，不擅自修改配置。

## 4. 推送与 PR

- `git push`、开 PR 需要用户在本次会话里同意（或用户授权的项目经理批准）。先问，再做。
- PR 描述：背景（为什么）、改了什么、怎么测的、已知限制；末尾按系统提示加署名。
- 开 PR 后提醒用户用 code-review 技能审一遍，修完再合。

## 5. 合并

- 统一用 squash & merge。
- 合并前确认 review 意见都处理了、CI 通过。
- 合并后按 `/flow:clean` 清理分支和 worktree（同样先列清单再删）。
