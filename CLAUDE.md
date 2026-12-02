# claude-desktop-plugins

自用 Claude 桌面端插件（mod）集合。根目录是本地 marketplace，插件在 `plugins/<名字>/`，安装方式见 README。

## 检查

每个插件目录下：

```bash
tsc -p plugins/<名字>
claude plugin test plugins/<名字>
claude plugin validate .
```

提交以这三项通过为前提。

版本记录：lucid、session-board 沿用各自目录下的 `CHANGELOG.md`（按版本倒序，lucid 从 0.3 起一直这样记），不改成 `docs/releases/`；新插件（如 flow）按全局规则写 `plugins/<名字>/docs/releases/<版本>.md`。

只有技能、没有 mod 的插件（如 flow）没有 `tsconfig.json`，也没有 hooks 模块，`tsc` 和 `claude plugin test` 都不适用（后者报「no hooks module to load」），只跑 `claude plugin validate`。技能自带脚本的，再跑脚本的单元测试（flow：`python3 -B -I -m unittest discover -s plugins/flow/tests`，`-B` 免得生成 `__pycache__`）。

- 插件技能的命令名固定是 `<插件名>:<技能名>`，`claude plugin validate plugins/<名字>` 的 Provides 里能看到（2026-12-02 flow 实测）。
- 不安装就看组件清单和常驻 token 开销：`claude --plugin-dir plugins/<名字> plugin details <名字>`。设了 `disable-model-invocation: true` 的技能只在用户输入时运行，常驻开销小（flow 的 16 个技能约 320 token，以这条命令的输出为准）。
- 本机 `claude -p` 报「Not logged in」（桌面端的登录不给命令行用），没法用无头模式试跑命令；`claude plugin eval` 也一样跑不起来（2026-12-02 实测，评测和评分都报 Not logged in）。要实测就安装后在桌面端新开会话。

## 已知约束（各条注明实测日期，未注明的为 2026-11-26）

- **MCP 工具结果有输出上限**：`$.mcp.call` 和 `$.tool.call` 都受约束，直连并不能跳过。超限时只返回一段 `exceeds maximum allowed tokens` 提示，并把全文写进**调用方会话**的 `~/.claude/projects/<项目>/<会话>/tool-results/` 目录。插件定时调用时，每次刷新都会写一份。
  - `ccd_session_mgmt.list_sessions` 每个会话约 480 字符，约 200 个就超限（实测 427 个、20 万字符时超限）。它没有分页参数，只能靠 `limit` 取最近一批。
  - **没超限也会写文件**（session-board 实测，2026-11-28）：结果超过约 3.2 万～5.3 万字符，引擎照样返回全文，但同时把全文另存进调用方会话的 `tool-results` 目录。含已归档的 100 个会话约 5.3 万字符（每个约 530 字符），每分钟一份，两天全机 4860 份。定时调用的工具要把每次结果压在 3 万字符以内：只取最近一批合并进缓存，其余用 `get_session` 这类小结果的工具轮流核对。
- **搬走或删掉开发中的 mod 目录，并不会卸载已加载的模块**，它的 `$.clock.every` 定时器会继续跑。要停掉它，在原路径放一个同名、`register` 为空的空壳，让引擎重新加载一次。
- **已安装插件跑的是安装时复制的缓存，不是仓库目录**（2026-11-26 实测）：`claude plugin list` 显示「Read from: 仓库目录」，但 `~/.claude/plugins/installed_plugins.json` 里记着安装时的版本和 `installPath`（`~/.claude/plugins/cache/<marketplace>/<插件>/<版本>/`）。改了 `plugin.json` 的版本号后，记录还是旧版本，会话照样加载旧缓存，`/reload-plugins` 也没用。**每次发版（改版本号）之后执行 `claude plugin update <插件>@claude-desktop-plugins --scope user`**，然后**重启会话进程**：`/reload-plugins` 不会切到新的缓存目录（2026-11-26 实测，reload 后进程仍记在旧版本的 `.in_use` 下）。桌面端要退出再打开 app。哪些进程在用哪份缓存，看缓存目录下的 `.in_use/<pid>`。
- **加载插件时还会去 marketplace 目录核对清单**（2026-12-02 flow 实测）：代码跑的是缓存，但 marketplace 指向的目录（本仓库主检出）里的 `marketplace.json` 必须有这个插件，否则 `claude plugin list` 显示 `failed to load: Plugin … not found in marketplace`。新插件还在功能分支上时，只把主检出临时切过去安装不够；切回 main 后照样加载失败，要让主检出的 main 也包含它（本地 `merge --ff-only`，合 PR 后再 `reset --hard origin/main` 对齐）。
- **`$.store` 按插件来源分开存**：文件在 `~/.claude/plugins/store/<插件>_<来源>-<哈希>.json`。开发版（dev-mods，来源 `inline`）和正式安装版各有一份，互相看不到。要验证某个版本是否真的在跑，看它的存储文件里有没有新版才写的键。
- 测试里 `$.ui.mount` 之间会保留 `$.state`（同一个 `test` 内），按「当前是否已展开」决定要不要点开关，别默认它是初始状态。
- 测试里 `Progress` 会被展开成 `Text`，按文字断言；`tool.call` 的输入里会带引擎加的 `tool_use_id`。
- 终端的元素表里有 `Svg` 这个键，但不绘制任何东西：判断能不能画 SVG 要看 `e.surface !== 'terminal'`，不能用 `'Svg' in table`。
- `mock.store(on)` 自己注册了 `store.get` / `store.set`，测试里再 `on('store.set')` 会报「registered twice」。要读回写入的内容，自己用这两个事件实现一个内存 store。
- **插件在每个会话里各跑一份**：`$.state` 和模块变量都只属于本会话，切到另一个会话就是另一份从头开始的实例。要「全局」的数据就写进 `$.store`：它在会话之间保留（类型文档写明），适合放上次的上下文读数这类数据；session-board 用共享快照 + 刷新租约，只让一个会话调用会话服务。同时运行的几个会话之间，写入能不能马上被对方读到，还没实测。快照里不要存因会话而异的字段（例如「当前会话」），读出来时再按本会话补上。
- **会话状态靠各会话自己上报**：会话服务不提供「正在执行 / 等授权」。插件听本会话的 `turn.start`、`turn.complete`、`prompt.submit`、`tool.check`（结果为 `ask`）、`tool.run`、`tool.call`（`AskUserQuestion`）、`ui.notify`，写进 `$.store`。`tool.check` 在权限模式放行之前触发，bypass 模式下也可能先看到 `ask`，所以要在 `tool.run` 时改回工作中。`AskUserQuestion` 本身也会经过 `tool.check`，要跳过。
- 钩子里 `void` 出去的异步写入要接 `.catch`（写进 `$.ui.log(..., { to: 'debug' })`）：测试结束或模块卸载后写 store 会被拒，没接住就是「a rejection nothing handled」。测试工具的 `$.ui` 没有 `notify`，通知这一路没法在单元测试里触发。
- **没有模态弹框，面板里也收不到右键**：`$.ui.ask` 只能提问；再 `$.ui.open` 一个面板会变成同一侧栏里的另一个标签页；`ContextMenu`（右键菜单）只对对话记录开放。要看详情就用按钮在行下方展开。
- **别用「悬停才显示」的按钮**（`display="none"` + `hover={{ scope, display: 'flex' }}`）：桌面端实测（session-board，2026-11-28）按钮一直闪、点不到。按钮外再包一层带自己 `scope` 的 Box 时，鼠标移到按钮上，原来那一行的悬停就断了，按钮被隐藏，鼠标落回行上又显示，来回切换。行内操作按钮一直显示（`dimColor` 变淡）即可；`hover` 只用来改底色，不要用来切换显示。
- 悬停浮出卡片（绝对定位 + `display="none"` + `hover={{ display: 'flex' }}`）在桌面端能显示，但 `backgroundColor="inverseText"` 不会变成不透明底色，卡片和下面的行叠在一起看不清（2026-11-26 实测）。主题色 `promptBorder` 做悬停底色太重。
- **跳到任意会话**：app 的 `open_session_in` 只接受本会话和它启动的子会话。插件里用 `$.process.run(['open', link])` 打开 `list_sessions` 给的 `claude://claude.ai/epitaxy/<id>` 深链接，macOS 上实测可用。
- Box 的 `width` 只接受整数或整数百分比（`"33%"`），`"33.33%"` 会让整棵树被拒；没有 `flexBasis`。可收缩的行要加 `minWidth={0}`，否则长文字会把右侧内容挤出面板。

- **回复里的 Markdown 图片用不了 app 的原生看图**（2026-12-02 实测）：`![](file://…)` 完全不画（`/tmp` 和 `~/Library/Caches` 下都试过）；`https` 图片先显示「Show Image」占位，点了才加载，再点图片弹的是「Open external link」对话框，没有原生放大。插件的 `Svg` 也没有全屏属性，`$.ui.open` 只有侧栏、输入框上方、小组件三种位置，没有弹层。要放大看图只能放进侧栏面板（lucid「看大图」）。
- **桌面端的 `Svg` 只给 `width` 会被默认限高约 190 像素**，宽图整体被压小；`width` 和 `height` 要一起给（lucid 实测，2026-11-27）。
- **`prompt.compose`、`prompt.context` 钩子都会被内置的 `cc-plugin-sec-default` 跳过**（后者 2026-11-30 实测），mod 改不了系统提示，也往不了会话第一条消息里加上下文；要给每个会话加常驻上下文，用插件 `hooks/hooks.json` 里的 `SessionStart` 命令钩子（与 `modules` 并存，输出即附加上下文，lucid 0.5.0 实测可用；命令里的 `${CLAUDE_PLUGIN_ROOT}` 要加双引号）；要教模型格式，放进插件自带的技能（`skills/<名字>/SKILL.md`）。
- **只有 `Button` 和 `Markdown` 里的链接能响应点击**，`Box` 不行。桌面端的 `plain` Button 画成无边框文字，可以把标题、提示、预览都放进去当整块可点区域。
- **桌面端的 `Button` 设了 `label` 就只画 label 文字**，里面带样式的 `Text` 不显示（lucid 实测）；要显示里面的内容就别写 `label`，引擎会用里面的文字补上。`Code` 代码块自带复制图标。
  - 不写 `label` 时也只取里面的**文字**，`Text` 的颜色、字号、粗细、`dimColor` 在桌面端都不生效（session-board 实测，2026-11-28：分区标题里的橙色箭头和灰色数量都画成了默认样式）。要分层次，就把带样式的 `Text` 放在按钮外面；按钮自己能用的只有 `dimColor`（平时变淡、悬停恢复）和 `variant`。
- **终端 `Image` 在 iTerm2 里只认直接传入的 PNG / RGBA 字节**，`{ file, format: 'png' }` 路径只有 kitty、Ghostty 读，iTerm2 里只显示 `alt`（lucid 0.6.0 实测踩到）。字节最多 2 MiB；引擎会校验 PNG 文件头，测试里要用真图。
- `e.viewport.columns` 是字符列数，不是像素；桌面端一列约 8 CSS 像素（lucid 用截图里正文字号核对过）。更多见 `plugins/lucid/README.md` 的「已踩过的坑」。

- **同一会话里装了正式版、又加载了开发版（dev-mods），两者都处理同一种内容时，正式版先画**，开发版拿不到（lucid 实测，2026-11-27）。让用户验收开发版之前，先看 `~/.claude/plugins/cache/<市场>/<插件>/<版本>/.in_use/` 里有没有本会话的进程号（`$PPID`），确认会话实际在跑哪个版本；正式版也认识这种代码块时，给开发版加一个只有它认识的别名（如 ` ```steps-dev `）来验收。会话进程会自己重启（不用重启 app），重启后就换成正式安装的最新缓存。

- **`.tsx` 里别用 `h` 当变量名**：JSX 编译成全局函数 `h(...)`，`list.map(h => <Button …/>)` 会把它盖掉，绘制时报 `h is not a function`；类型检查和不画这段的测试都发现不了（sync 0.1.0 实测，2026-11-30）。
- **`$` 只能传给本模块里的普通函数，不能传给对象方法**：`reader.refresh($)` 会让整个模块加载失败（`$ itself is passed as an argument`），`readTerminalEnv($)` 这种模块内函数可以。需要读文件的类只负责算范围、解析文字，读文件留在钩子模块里做（sync 实测）。
- **`ui.render` 钩子里不能写状态**：绘制中调 `update($, atom, …)` 会被拒（`state.set: denied … drawing is pure`）。绘制时要补读数据就只读、不触发重画，让下一次事件再改 atom（sync 实测）。
- 测试里模拟 `$.session.info()`、`$.fs.*`、`$.env.get` 这类底层操作：`on('session.info', () => ({ value: … }))`，返回值包在 `value` 里；画面板的测试要把面板真正挂载一次，纯函数测试兜不住绘制错误。

- **worktree 里跑 `tsc -p plugins/<名字>` 之前，先确认 `.claude-plugin/types/` 在**：这个目录由引擎加载插件时生成、不进 git，新 worktree 里没有。缺了它 `tsconfig.json` 的 `extends` 落空，`tsc` 按默认配置把每个 `.ts` 编译成同名 `.js` 写在源码旁边（2026-11-30 在 lucid 里生成了 16 个，核对都有同名源文件、未被跟踪后删掉）。从已加载的开发版或 `~/.claude/plugins/cache/` 里同版本引擎的插件复制一份过来。

- **插件里单个模块文件不能超过 1 MiB**：超了整个模块加载失败（`… is over 1048576 bytes and was not read`）。要引第三方库，先看它打包后的单文件大小（2026-12-01：ELK 1.6 MB 用不了，换成 dagre 107 KB）。第三方代码原样放进插件的 `vendor/<库名>/`，只在前后加几行包成 ES 模块，连同许可证一起放；模块里只能 `import` 插件自己目录下的文件。

## 发布前

插件一旦 `--scope user` 安装，之后新开的会话都会加载它。凡是会定时调用工具、写文件、发请求的改动，先在开发 mod（dev-mods）里跑一个刷新周期，确认没有副作用（例如看 `tool-results` 目录有没有新文件），再装到全局。
