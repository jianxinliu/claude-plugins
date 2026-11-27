# claude-desktop-plugins

自用的 Claude 桌面端插件集合。本仓库根目录是一个本地 marketplace，每个插件放在 `plugins/<名字>/`。

| 插件 | 说明 |
| --- | --- |
| [session-board](plugins/session-board/README.md) | 侧边栏会话面板：近两周会话、运行中会话的上下文用量、已归档可恢复 |
| [lucid](plugins/lucid/README.md) | 回复里的高亮框、折叠卡、图表、架构图 / 流程图 / 时序图、对比表、步骤清单，图可放大、保存为 PNG/SVG |

## 安装

```bash
claude plugin marketplace add ~/workspace/claude-desktop-plugins
claude plugin install session-board@claude-desktop-plugins --scope user
claude plugin install lucid@claude-desktop-plugins --scope user
```

## 发布新版本

安装时会把插件复制一份到 `~/.claude/plugins/cache/`，会话加载的是这份副本。改完代码、提升 `plugin.json` 的版本号后：

```bash
claude plugin update <插件>@claude-desktop-plugins --scope user
```

然后退出并重新打开 Claude 桌面 app。`/reload-plugins` 不会切到新版本的缓存，实测无效。

## 新增插件

1. 在 `plugins/<名字>/` 下放 `.claude-plugin/plugin.json`、`hooks/hooks.json`、`hooks/register.tsx`。
2. 在 `.claude-plugin/marketplace.json` 的 `plugins` 里加一条，`source` 写 `./plugins/<名字>`。
3. `claude plugin validate .` 校验，`claude plugin install <名字>@claude-desktop-plugins --scope user` 安装。
