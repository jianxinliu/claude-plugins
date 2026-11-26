# claude-desktop-plugins

自用的 Claude 桌面端插件集合。本仓库根目录是一个本地 marketplace，每个插件放在 `plugins/<名字>/`。

| 插件 | 说明 |
| --- | --- |
| [session-board](plugins/session-board/README.md) | 侧边栏会话面板：近两周会话、运行中会话的上下文用量、已归档可恢复 |

## 安装

```bash
claude plugin marketplace add ~/workspace/claude-desktop-plugins
claude plugin install session-board@claude-desktop-plugins --scope user
```

插件直接从本目录读取：改完代码后在会话里执行 `/reload-plugins`（或新开会话）即可生效，不用重装。

## 新增插件

1. 在 `plugins/<名字>/` 下放 `.claude-plugin/plugin.json`、`hooks/hooks.json`、`hooks/register.tsx`。
2. 在 `.claude-plugin/marketplace.json` 的 `plugins` 里加一条，`source` 写 `./plugins/<名字>`。
3. `claude plugin validate .` 校验，`claude plugin install <名字>@claude-desktop-plugins --scope user` 安装。
