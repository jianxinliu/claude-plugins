# claude-desktop-plugins

自用的 Claude 桌面端插件集合。仓库根目录就是一个 marketplace，每个插件放在 `plugins/<名字>/`。

| 插件 | 说明 |
| --- | --- |
| [session-board](plugins/session-board/README.md) | 侧边栏会话面板：按原生分区管理会话（置顶、重命名、移动分区、子会话嵌套），上下文用量，已归档可恢复，可代替原生会话侧边栏 |
| [cc-im-bridge](https://github.com/jianxinliu/cc-im-bridge) | 把会话接到本地 IM 中转（企微）：收消息进会话、回复发回 IM。项目在自己的仓库里，这里只引用其中的 `mod/cc-im-bridge`；要先按那边的 README 装好中转服务 |
| [lucid](plugins/lucid/README.md) | 回复里的高亮框、折叠卡、图表、架构图 / 流程图 / 时序图、对比表、步骤清单、同步块（回复末尾单列替你做的决定、假设、没核实的事），图可放大、保存为 PNG/SVG |
| [flow](plugins/flow/README.md) | 把开工、完成核对、提交发布、清理、收尾接手、核出处、记教训、整理 CLAUDE.md / AGENTS.md 这些固定流程做成 `/flow:*` 命令 |

## 安装

```bash
claude plugin marketplace add jianxinliu/claude-plugins
claude plugin install session-board@claude-desktop-plugins --scope user
claude plugin install lucid@claude-desktop-plugins --scope user
claude plugin install flow@claude-desktop-plugins --scope user
claude plugin install cc-im-bridge@claude-desktop-plugins --scope user
```

cc-im-bridge 从它自己的公开仓库拉取（`mod/cc-im-bridge` 子目录），改了那边的代码要先推送，这里 `claude plugin update` 才拿得到。

改自己的插件时，第一行换成本地路径 `claude plugin marketplace add ~/workspace/claude-desktop-plugins`，装的就是工作副本。

## 发布新版本

安装时会把插件复制一份到 `~/.claude/plugins/cache/`，会话加载的是这份副本。改完代码、提升 `plugin.json` 的版本号后：

```bash
claude plugin update <插件>@claude-desktop-plugins --scope user
```

然后退出并重新打开 Claude 桌面 app。`/reload-plugins` 不会切到新版本的缓存，实测无效。

## 新增插件

1. 在 `plugins/<名字>/` 下放 `.claude-plugin/plugin.json`，再按需要放 `hooks/hooks.json` + `hooks/register.tsx`（mod）或 `skills/<名字>/SKILL.md`（只有技能的插件，如 flow）。
2. 在 `.claude-plugin/marketplace.json` 的 `plugins` 里加一条，`source` 写 `./plugins/<名字>`。
3. `claude plugin validate .` 校验，`claude plugin install <名字>@claude-desktop-plugins --scope user` 安装。
