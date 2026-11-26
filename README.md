# session-board

Claude 桌面端侧边栏面板，集中查看所有 Code 会话。

- **活跃**：当前会话在最前，其次是运行中的会话，再按最近活动排序；运行中的会话显示上下文用量（已用 / 窗口 · 百分比），接近自动压缩线时变红。
- **已归档**：默认折叠，点开后每次显示 30 个，可继续展开；每行有「恢复」按钮。
- 面板里**不提供归档**，归档只在 app 里操作。
- 每 60 秒自动刷新一次，面板右上角可手动刷新；`/sessions` 重新打开面板。

## 安装

本目录同时是一个本地 marketplace，安装后直接从本目录读取：

```bash
claude plugin marketplace add ~/workspace/session-board
claude plugin install session-board@session-board --scope user
```

装好后新开的会话自动加载。改了代码后，在会话里执行 `/reload-plugins`（或新开会话）即可生效，不用重装。

## 数据来源

插件调用 app 自带的会话管理 MCP 服务器 `ccd_session_mgmt`：

| 用途 | 工具 |
| --- | --- |
| 会话列表（含归档） | `list_sessions`（不含当前会话） |
| 当前会话信息 | `get_session`（`self`） |
| 上下文用量 | `get_usage`，只对运行中的会话调用；空闲会话没有读数 |
| 恢复 | `unarchive_session` |

优先用 `$.mcp.call` 直连，拿到的是完整结果。直连失败时退回 `$.tool.call`：这条路径的结果受模型侧输出上限约束，超长时引擎会把结果写进会话的 `tool-results` 目录，所以只取最近 40 个会话，面板顶部会给出提示。

不读写任何会话文件，不发通知。

## 开发

```bash
claude plugin validate .
claude plugin test .
tsc -p .
```

## 版本记录

### 0.2.0

- 改为独立目录的正式插件，目录本身即本地 marketplace。
- 会话列表改用 `$.mcp.call` 直连，修复会话多时（400+）列表超出工具输出上限、每次刷新都写一份大文件的问题；直连失败时限量退回。
- 去掉归档按钮，只保留恢复（单击生效）。

### 0.1.0

- 首个版本：活跃 / 已归档分组、上下文用量进度条、定时刷新、两次确认的归档与恢复。
