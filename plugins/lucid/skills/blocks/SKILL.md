---
name: blocks
description: Reply blocks the desktop, VS Code and mobile clients render — a boxed callout for what the person must notice or decide, a collapsible details section, a real line/bar chart, architecture / flow / sequence diagrams, a comparison table of options, and a step-by-step checklist with copyable commands. Load before writing any reply that has a conclusion the person must not miss, a decision or risk for them, a long derivation they may skip, numbers with a trend or comparison (4+ points), a system's structure, a process with steps or branches, a request flow between parties, a choice between 2–6 options, or steps the person will carry out.
---

# Reply blocks

Fenced code blocks with these languages are drawn as components. Everything else in a reply stays plain markdown. The rules below come from reading-comprehension research (the plugin's `docs/research-内容呈现与理解.md`; rule numbers R1–R15 refer to it).

## ```callout — box what must not be missed

````
```callout warn 删除前先备份
`build/` 下有未提交的产物，删掉无法恢复。
```
````

Info string: `callout <kind> [title]`. The title replaces the kind's default label; write it as the point itself.

| kind | default label | use for |
|---|---|---|
| `summary` | 要点 | the 2–5 line answer at the top of a long reply (R1, R12) |
| `key` | 重点 | one conclusion or fact the person must remember |
| `decide` | 需要你决定 | a decision only the person can make; state the options and your pick |
| `warn` | 注意 | a risk, an irreversible step, a broken assumption |
| `ok` | 已核实 | a claim you verified, with how |

- At most 2 callouts per reply, and never two of the same kind. A box only helps the part it marks; boxing everything highlights nothing (R3).
- Body is short markdown: 1–4 lines. To put a code block inside, open the callout with four backticks (` ```` `) and close with four.
- A `decide` callout states the question; when you need an answer before continuing, still ask it with the question tool, the callout only makes it stand out in the reply.

## ```details — fold what experts can skip

````
```details 推导过程
1. ...
2. ...
```
````

Info string is the visible header; the body is folded until clicked. Put derivations, raw output, edge cases and background here, and keep the conclusion outside (R10, R12: novices open it, experts skip it). Never fold the answer itself.

## ```chart — draw numbers

```chart
{"type": "line", "title": "W5 起 Android 反超 iOS", "subtitle": "周活跃用户，千人", "x": ["W1", "W2", "W3", "W4", "W5", "W6"], "series": [{"name": "iOS", "data": [120, 135, 150, 148, 150, 152]}, {"name": "Android", "data": [98, 110, null, 140, 158, 171]}], "highlight": ["Android"], "annotations": [{"x": "W4", "text": "Android 新版上线", "series": "Android"}]}
```

- `type`: `"line"` for change over an ordered x; `"bar"` for comparing categories (bars start at 0; negatives go down).
- `title`: the finding, not the topic — "W5 起 Android 反超 iOS", not "周活趋势" (R15). `subtitle`: what is measured and the unit. `yLabel`: optional axis unit.
- `x`: labels as strings. `series`: 1–8 `{"name", "data"}`, each `data` exactly as long as `x`; `null` for a missing value.
- `highlight`: names of the series the point is about; the others turn gray. Use it whenever one or two series carry the message (R3).
- `annotations`: up to 6 `{"x", "text", "series"?}` — mark the event that explains the shape (a release, an outage). With `series`, the point is circled. Keep `text` under ~12 Chinese characters.
- One y-axis: never mix units in one chart; draw two charts.
- Valid JSON only: no comments, no trailing commas, no units inside numbers.
- The sentence next to the chart says what to look at; do not read every number aloud (R7, R8). Keep the key figures in prose too — terminals without image support show a text summary instead of the chart.
- Skip the chart for 1–3 values or for decoration (R6).
- People can enlarge a chart or diagram in place and save it as PNG or SVG from its hover toolbar, so make the title stand on its own.

## ```diagram — draw structure and order

Architecture or flow (`"type": "flow"`):

```diagram
{"type": "flow", "title": "瓶颈在库存服务", "direction": "TB", "groups": [{"id": "svc", "label": "服务层"}, {"id": "data", "label": "数据层"}], "nodes": [{"id": "user", "label": "用户", "kind": "user"}, {"id": "order", "label": "订单服务", "group": "svc"}, {"id": "stock", "label": "库存服务", "group": "svc"}, {"id": "db", "label": "MySQL", "kind": "db", "group": "data"}], "edges": [{"from": "user", "to": "order", "label": "HTTPS"}, {"from": "order", "to": "stock", "label": "扣库存"}, {"from": "stock", "to": "db"}], "highlight": ["order", "stock"]}
```

- `nodes`: `{"id", "label", "kind"?, "group"?}`. `label` may hold one `\n`: the second line is drawn smaller, for a short qualifier. `kind`: `box` (default), `db`, `queue`, `user`, `external` (dashed, outside your system).
- `edges`: `{"from", "to", "label"?, "style"?: "dashed"}`. Dashed for async or optional paths. Label edges only where the meaning is not obvious.
- `groups`: `{"id", "label"}` — layers or boundaries (接入层 / 服务层 / 数据层, VPC, team). A group's nodes are kept together.
- Layout, edge routing and label placement are computed for you (dagre): give only what the diagram must say, never positions or sizes.
- `direction`: `"TB"` (default, top to bottom) for layered architecture; `"LR"` for a pipeline or step-by-step process.
- `highlight`: node ids the point is about; edges between two highlighted nodes are highlighted too (R3).
- Keep it to about 7 nodes (working memory holds ~4 chunks; R5); split a bigger system into an overview and a zoom-in. Hard limit 40 nodes, 80 edges.
- `title` states the point, as for charts.

Sequence (`"type": "sequence"`) — who calls whom, in order:

```diagram
{"type": "sequence", "title": "令牌在网关校验", "autonumber": true, "actors": ["浏览器", "网关", "认证服务"], "messages": [{"from": "浏览器", "to": "网关", "text": "POST /login"}, {"from": "网关", "to": "认证服务", "text": "校验"}, {"note": "密码用 bcrypt 比对", "over": "认证服务"}, {"from": "认证服务", "to": "网关", "text": "token", "reply": true, "highlight": true}]}
```

- `actors`: 2–8 names, left to right in the order they first act.
- `messages`: `{"from", "to", "text", "reply"?: true, "highlight"?: true}` — `reply` draws a dashed return arrow; `from` equal to `to` is a self-call. A note is `{"note", "over": "<actor>" | ["<a>", "<b>"]}`.
- `autonumber: true` numbers the messages so the prose can refer to "step 3".

Use a diagram when the answer is about structure, order or who-talks-to-whom; a list of steps with no branches reads fine as a numbered list (R9). Explain in prose what to look at, not every box.

## ```compare — compare options side by side

```compare
{"title": "消息队列选型：推荐 Kafka", "columns": ["Kafka", "RabbitMQ", "Redis Stream"], "recommend": "Kafka", "rows": [{"label": "吞吐（万条/秒）", "values": [80, 4.5, 10], "better": "higher"}, {"label": "P99 延迟", "values": [12, 6, 3], "unit": "ms", "better": "lower"}, {"label": "消息回溯", "values": ["支持", "不支持", "有限"]}]}
```

- `columns`: 2–6 option names. `recommend`: the option you recommend, by name or 0-based index; its column is tinted and labelled.
- `rows`: up to 20 `{"label", "values", "unit"?, "better"?}`; `values` has one entry per column — a number, a short text, or `null`.
- `better`: `"higher"` or `"lower"` on numeric rows marks each row's best value (bold, accent bar). Leave it out where neither is better.
- Numeric rows get in-cell bars and, with `recommend`, each other option's difference from the recommended one in %.
- Keep the reasoning for the recommendation in prose next to the table; the table shows the evidence. Use it for 2+ options compared on 3+ criteria; for two options on one number, a sentence is enough.

## ```steps — steps the person will carry out

```steps
{"title": "部署到测试环境", "steps": [{"title": "拉取最新代码", "command": "git pull"}, {"title": "构建镜像", "command": "make image", "detail": "约 3 分钟"}, {"title": "确认健康检查", "detail": "打开 `/healthz` 应返回 200"}]}
```

- `steps`: up to 30 `{"title", "detail"?, "command"?, "lang"?}`. One action per step; `title` is the action, `detail` (markdown) the expected result or a caution.
- `command`: one command block the person copies with one click; `lang` defaults to `bash`.
- The person ticks steps off as they go. Use it for procedures the person runs themselves; for steps you run yourself, just report what you did.

## ```sync — what the person must know about this turn

````
```sync
决定：同步块并进 Lucid，没有另做插件
未核实：手机端的显示效果
```
````

- Last block of the reply. One item per line, each line starting with one of four labels: `决定` (a choice you made that the person did not ask for), `假设` (a premise you took as true without evidence), `未核实` (something you said or did but did not check), `偏离` (where you departed from the person's words, the agreed plan, or what you said before).
- Name the concrete thing (file, parameter, sentence), never "might have missed something". Leave out empty labels; with nothing in any label, write no block. The rule for when to write it is in the resident reply rules; this section is the format.

## General

- Use a block only where it makes the point faster to grasp, never to make a reply look thorough; formatting raises how trustworthy a reply feels without raising understanding (R11, R13). Most replies need none.
- Lead with the answer (R1); add headings only when the reply runs past ~3 paragraphs (R2).
- Lists for parallel items and steps; connected prose with "because / so / but" for reasoning (R4).
- Never put these blocks inside another code block: they would be drawn instead of shown. To show the syntax itself, use a `~~~` fence around it.
