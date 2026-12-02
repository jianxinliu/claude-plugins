import type { On } from 'claude-code'
import { expect, test } from 'claude-code/testing'
import { diagramAlt, layoutEr, layoutFlow, parseDiagramSpec, renderDiagramSvg } from '../hooks/diagram'
import type { DiagramSpec, ErSpec, FlowSpec } from '../hooks/diagram'
import { diagramText } from '../hooks/terminal'

const fence = (body: unknown) => '```diagram\n' + JSON.stringify(body) + '\n```'

const MSG = { plugin: 'lucid', component: 'AssistantMessage', requestId: 'msg-2' } as const

function engineDrawsText(on: On) {
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine:{(e.props as { text: string }).text}</Text>
  })
}

function parse(json: unknown): DiagramSpec {
  const r = parseDiagramSpec(JSON.stringify(json))
  if (!r.ok) throw new Error(r.error)
  return r.spec
}

function parseError(json: unknown): string {
  const r = parseDiagramSpec(JSON.stringify(json))
  return r.ok ? '' : r.error
}

const ARCH = {
  type: 'flow',
  title: '下单链路',
  groups: [
    { id: 'svc', label: '服务层' },
    { id: 'data', label: '数据层' },
  ],
  nodes: [
    { id: 'user', label: '用户', kind: 'user' },
    { id: 'order', label: '订单服务', group: 'svc' },
    { id: 'stock', label: '库存服务', group: 'svc' },
    { id: 'db', label: 'MySQL', kind: 'db', group: 'data' },
  ],
  edges: [
    { from: 'user', to: 'order', label: 'HTTPS' },
    { from: 'order', to: 'stock' },
    { from: 'order', to: 'db' },
    { from: 'db', to: 'order', label: '回调', style: 'dashed' },
  ],
  highlight: ['order', 'stock'],
}

const SEQ = {
  type: 'sequence',
  autonumber: true,
  actors: ['浏览器', '网关', '认证'],
  messages: [
    { from: '浏览器', to: '网关', text: 'POST /login' },
    { from: '网关', to: '认证', text: '校验' },
    { note: '用 bcrypt 比对', over: '认证' },
    { from: '认证', to: '认证', text: '签发 JWT' },
    { from: '认证', to: '浏览器', text: 'token', reply: true, highlight: true },
  ],
}

test('parseDiagramSpec：引用不存在的节点、分组、参与者都给出具体位置', () => {
  expect(parseError({ type: 'tree' })).toContain('"flow"、"sequence" 或 "er"')
  expect(parseError({ type: 'flow', nodes: [] })).toContain('nodes 应是非空数组')
  expect(parseError({ type: 'flow', nodes: [{ id: 'a' }, { id: 'a' }] })).toContain('"a" 重复')
  expect(parseError({ type: 'flow', nodes: [{ id: 'a', kind: 'cloud' }] })).toContain('nodes[0].kind')
  expect(parseError({ type: 'flow', nodes: [{ id: 'a', group: 'g' }] })).toContain('不在 groups 里')
  expect(parseError({ type: 'flow', nodes: [{ id: 'a' }], edges: [{ from: 'a', to: 'b' }] })).toContain('edges[0].to "b"')
  expect(parseError({ type: 'flow', nodes: [{ id: 'a' }], highlight: ['x'] })).toContain('"x" 不是任何节点')
  expect(parseError({ type: 'sequence', actors: ['A'], messages: [] })).toContain('至少 2 个')
  expect(parseError({ type: 'sequence', actors: ['A', 'B'], messages: [{ from: 'A', to: 'C', text: 'x' }] })).toContain(
    'messages[0].to "C" 不在 actors 里',
  )
  expect(parseError({ type: 'sequence', actors: ['A', 'B'], messages: [{ note: 'n', over: 'Z' }] })).toContain('over')
})

type Box = { x: number; y: number; w: number; h: number }
const overlaps = (p: Box, q: Box) => p.x < q.x + q.w && q.x < p.x + p.w && p.y < q.y + q.h && q.y < p.y + p.h
const inside = (p: Box, outer: Box) => p.x >= outer.x && p.y >= outer.y && p.x + p.w <= outer.x + outer.w && p.y + p.h <= outer.y + outer.h

// 截图里排乱过的那张图：跨组的回头线、带标签的长连线、两行的节点文字。
const POOLHUB = {
  type: 'flow',
  title: '平台转发上号操作，授权在实例上完成',
  groups: [
    { id: 'hub', label: 'PoolHub 平台' },
    { id: 'ins', label: '实例 A / B / …（各客户处）' },
  ],
  nodes: [
    { id: 'who', label: '管理员 / 租户', kind: 'user' },
    { id: 'web', label: '控制台\n(租户只看上号页)', group: 'hub' },
    { id: 'api', label: '上号转发 + 上报收集', group: 'hub' },
    { id: 'hb', label: '心跳子服务\n(aiHeartbeat)', group: 'hub' },
    { id: 'ops', label: '导出监听 /ops/v1/*', group: 'ins' },
    { id: 'gw', label: 'sub2apiw', group: 'ins' },
    { id: 'up', label: 'Anthropic', kind: 'external' },
  ],
  edges: [
    { from: 'who', to: 'web' },
    { from: 'web', to: 'api' },
    { from: 'api', to: 'ops', label: '签名的上号请求（入站）' },
    { from: 'ops', to: 'gw' },
    { from: 'gw', to: 'up', label: '经账号代理换 token' },
    { from: 'gw', to: 'api', label: '账号上报（出站，签名）', style: 'dashed' },
    { from: 'gw', to: 'hb', label: 'GET /heartbeat', style: 'dashed' },
  ],
  highlight: ['api', 'ops'],
}

for (const [name, json] of [['ARCH', ARCH], ['POOLHUB', POOLHUB]] as const) {
  test(`流程图 ${name}：节点互不重叠，连线标签不压节点，组框装下成员、不装组外节点`, () => {
    const spec = parse(json) as FlowSpec
    const layout = layoutFlow(spec)
    const nodes = [...layout.nodes.values()]
    expect(nodes).toHaveLength(spec.nodes.length)
    for (const p of nodes) for (const q of nodes) if (p !== q) expect(overlaps(p, q)).toBe(false)
    for (const e of layout.edges) {
      if (!e.label) continue
      const box = { x: e.label.x - e.label.w / 2, y: e.label.y - 10, w: e.label.w, h: 20 }
      for (const n of nodes) expect(overlaps(box, n)).toBe(false)
    }
    for (const g of layout.groups) {
      for (const n of nodes) {
        if (n.node.group === g.group.id) expect(inside(n, g)).toBe(true)
        else expect(overlaps(n, g)).toBe(false)
      }
    }
    // 画布装得下所有东西
    for (const n of nodes) expect(n.x >= 0 && n.y >= 0 && n.x + n.w <= layout.width && n.y + n.h <= layout.height).toBe(true)
  })
}

test('流程图：分组名再长，组框也不撑宽去压组外节点；标题按框宽截断', () => {
  // 组外节点 b 排在组的右边时，曾被为标题撑宽的组框盖住。
  const layout = layoutFlow(
    parse({
      type: 'flow',
      groups: [{ id: 'g', label: '实例 A / B / …（各客户处）很长的分组名' }],
      nodes: [{ id: 'r', label: '根' }, { id: 'a', label: 'A', group: 'g' }, { id: 'b', label: 'B' }],
      edges: [{ from: 'r', to: 'b' }, { from: 'r', to: 'a' }],
    }) as FlowSpec,
  )
  const group = layout.groups[0]
  const b = layout.nodes.get('b')
  if (!group || !b) throw new Error('缺组或节点')
  expect(overlaps(group, b)).toBe(false)
})

test('流程图：节点 id 写成和分组同名的样子，也不会被当成分组', () => {
  const layout = layoutFlow(
    parse({ type: 'flow', groups: [{ id: 'x', label: 'X' }], nodes: [{ id: 'group:x', label: '撞名' }, { id: 'm', label: 'M', group: 'x' }], edges: [{ from: 'group:x', to: 'm' }] }) as FlowSpec,
  )
  const n = layout.nodes.get('group:x')
  const m = layout.nodes.get('m')
  if (!n || !m) throw new Error('缺节点')
  expect(overlaps(n, m)).toBe(false)
  expect(n.h).toBe(42)
})

test('流程图：上下游按 TB 从上往下排，连线两端落在节点边上，回头的线方向不变', () => {
  const layout = layoutFlow(parse(ARCH) as FlowSpec)
  const y = (id: string) => layout.nodes.get(id)?.y ?? NaN
  // 只按连线定上下：db 只连着 order（没有 stock→db），和 stock 同层是对的。
  expect(y('user') < y('order') && y('order') < y('stock') && y('order') < y('db')).toBe(true)
  const near = (a: number, b: number) => Math.abs(a - b) < 1.5
  for (const e of layout.edges) {
    const from = layout.nodes.get(e.edge.from)
    const to = layout.nodes.get(e.edge.to)
    const first = e.points[0]
    const last = e.points[e.points.length - 1]
    if (!from || !to || !first || !last) throw new Error('缺节点或折点')
    const onBorder = (n: Box, pt: { x: number; y: number }) =>
      ((near(pt.x, n.x) || near(pt.x, n.x + n.w)) && pt.y >= n.y - 1 && pt.y <= n.y + n.h + 1) ||
      ((near(pt.y, n.y) || near(pt.y, n.y + n.h)) && pt.x >= n.x - 1 && pt.x <= n.x + n.w + 1)
    expect(onBorder(from, first)).toBe(true)
    expect(onBorder(to, last)).toBe(true)
  }
})

test('流程图：节点文字按 \\n 分行，多一行节点就高一行', () => {
  const layout = layoutFlow(parse(POOLHUB) as FlowSpec)
  expect(layout.nodes.get('web')?.lines).toEqual(['控制台', '(租户只看上号页)'])
  expect((layout.nodes.get('web')?.h ?? 0) - (layout.nodes.get('api')?.h ?? 0)).toBe(18)
  const svg = renderDiagramSvg(parse(POOLHUB))
  expect(svg).toContain('>(租户只看上号页)</text>')
  // 写成一行文字时换成空格
  expect(diagramAlt(parse(POOLHUB))).toContain('控制台 (租户只看上号页)')
})

test('流程图 SVG：高亮节点和两端都高亮的边用强调色，组框、虚线、标签都画出', () => {
  const svg = renderDiagramSvg(parse(ARCH))
  expect(svg.match(/class="hl"/g)?.length).toBe(2)
  expect(svg.match(/class="edge on"/g)?.length).toBe(1)
  expect(svg.match(/<rect class="g\d"/g)?.length).toBe(2)
  expect(svg).toContain('stroke-dasharray="6 4"')
  expect(svg).toContain('>HTTPS</text>')
  expect(svg).toContain('>回调</text>')
})

test('流程图 LR：从左往右排', () => {
  const spec = parse({ type: 'flow', direction: 'LR', nodes: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }] }) as FlowSpec
  const layout = layoutFlow(spec)
  const xs = ['a', 'b', 'c'].map(id => layout.nodes.get(id)?.x ?? 0)
  const ys = ['a', 'b', 'c'].map(id => layout.nodes.get(id)?.y ?? 0)
  expect(xs[0]! < xs[1]! && xs[1]! < xs[2]!).toBe(true)
  expect(new Set(ys).size).toBe(1)
})

test('时序图：高亮的自调用和其他高亮消息一样粗，箭头不变小', () => {
  const svg = renderDiagramSvg(parse({ type: 'sequence', actors: ['A', 'B'], messages: [{ from: 'A', to: 'A', text: '自查', highlight: true }] }))
  expect(svg).toMatch(/stroke-width="2.2"[^>]*marker-end="url\(#ahon\)"/)
})

test('时序图 SVG：编号、回复用虚线、自调用、便签、高亮消息', () => {
  const svg = renderDiagramSvg(parse(SEQ))
  expect(svg).toContain('>1. POST /login</text>')
  expect(svg).toContain('>4. token</text>')
  expect(svg.match(/class="life"/g)?.length).toBe(3)
  expect(svg).toContain('>用 bcrypt 比对</text>')
  expect(svg.match(/class="edge on"/g)?.length).toBe(1)
  expect(svg).toMatch(/class="edge on" d="[^"]+" stroke-width="2.2" stroke-dasharray="6 4"/)
})

test('回复里的 diagram 画成 Svg：平时按图的原宽，放大后撑满版面', async ($, on) => {
  engineDrawsText(on)
  const ui = await $.ui.mount({
    ...MSG,
    surface: 'desktop',
    viewport: { columns: 200, rows: 60 },
    props: { text: `架构如下：\n${fence(ARCH)}`, isFirstOfReply: true },
  })
  const svg = await ui.find({ type: 'Svg' })
  const natural = Number(/viewBox="0 0 (\d+) /.exec(String(svg?.props.source))?.[1])
  expect(svg?.props.width).toBe(natural)
  expect(String(svg?.props.alt)).toContain('架构图')
  await ui.press({ key: 'zoom1' })
  expect((await ui.find({ type: 'Svg' }))?.props.width).toBe(1600)
  await ui.unmount()
})

test('diagram 写错时保留原代码块并说明原因', async ($, on) => {
  engineDrawsText(on)
  const text = fence({ type: 'flow', nodes: [{ id: 'a' }], edges: [{ from: 'a', to: 'zz' }] })
  const ui = await $.ui.mount({ ...MSG, surface: 'desktop', props: { text, isFirstOfReply: true } })
  expect(await ui.find({ type: 'Svg' })).toBeUndefined()
  expect((await ui.find({ type: 'Text', text: /图示未渲染/ }))?.text).toContain('edges[0].to "zz"')
  await ui.unmount()
})

// ---------- 状态机：start / end 节点、自环 ----------

const STATE = {
  type: 'flow',
  direction: 'LR',
  nodes: [
    { id: 's', label: '开始', kind: 'start' },
    { id: 'c', label: '待支付' },
    { id: 'p', label: '已支付' },
    { id: 'e', label: '结束', kind: 'end' },
  ],
  edges: [
    { from: 's', to: 'c', label: '下单' },
    { from: 'c', to: 'p', label: '支付成功' },
    { from: 'c', to: 'c', label: '支付失败 [次数<3]' },
    { from: 'p', to: 'p', label: '对账' },
    { from: 'p', to: 'p', label: '补发通知' },
    { from: 'p', to: 'e' },
  ],
  highlight: ['p'],
}

const near = (a: number, b: number) => Math.abs(a - b) < 1.5
const onRectBorder = (n: Box, pt: { x: number; y: number }) =>
  ((near(pt.x, n.x) || near(pt.x, n.x + n.w)) && pt.y >= n.y - 1 && pt.y <= n.y + n.h + 1) ||
  ((near(pt.y, n.y) || near(pt.y, n.y + n.h)) && pt.x >= n.x - 1 && pt.x <= n.x + n.w + 1)

test('状态机：start / end 画成圆，替代说明叫状态图，文字版保留它们的名字', () => {
  const spec = parse(STATE)
  const svg = renderDiagramSvg(spec)
  expect(svg.match(/<circle class="dot"/g)?.length).toBe(2)
  expect(svg).not.toContain('>开始</text>')
  expect(diagramAlt(spec)).toContain('状态图')
  expect(diagramText(spec)).toContain('开始 → 待支付（下单）')
})

test('状态机 LR：自环画在节点上下两侧，标签不压任何节点，其他连线端点落在节点真实的边上', () => {
  const layout = layoutFlow(parse(STATE) as FlowSpec)
  const nodes = [...layout.nodes.values()]
  for (const p of nodes) for (const q of nodes) if (p !== q) expect(overlaps(p, q)).toBe(false)
  const c = layout.nodes.get('c')
  const p = layout.nodes.get('p')
  if (!c || !p) throw new Error('缺节点')
  const loops = layout.edges.filter(e => e.edge.from === e.edge.to)
  expect(loops).toHaveLength(3)
  const [cLoop, pTop, pBottom] = loops
  // c 的唯一一条环在上方；p 的两条一上一下
  expect(cLoop?.points.every(pt => pt.y <= c.y + 0.5)).toBe(true)
  expect(pTop?.points.every(pt => pt.y <= p.y + 0.5)).toBe(true)
  expect(pBottom?.points.every(pt => pt.y >= p.y + p.h - 0.5)).toBe(true)
  for (const e of loops) {
    const owner = layout.nodes.get(e.edge.from) as Box
    expect(onRectBorder(owner, e.points[0]!)).toBe(true)
    expect(onRectBorder(owner, e.points[e.points.length - 1]!)).toBe(true)
    if (!e.label) throw new Error('缺标签')
    const box = { x: e.label.x - e.label.w / 2, y: e.label.y - 10, w: e.label.w, h: 20 }
    for (const n of nodes) expect(overlaps(box, n)).toBe(false)
  }
  for (const e of layout.edges) {
    if (e.edge.from === e.edge.to) continue
    for (const [id, pt] of [[e.edge.from, e.points[0]], [e.edge.to, e.points[e.points.length - 1]]] as const) {
      const n = layout.nodes.get(id)
      if (!n || !pt) throw new Error('缺节点或折点')
      if (n.node.kind === 'start' || n.node.kind === 'end') {
        expect(near(Math.hypot(pt.x - (n.x + n.w / 2), pt.y - (n.y + n.h / 2)), n.w / 2)).toBe(true)
      } else {
        expect(onRectBorder(n, pt)).toBe(true)
      }
    }
  }
  for (const n of nodes) expect(n.x >= 0 && n.y >= 0 && n.x + n.w <= layout.width && n.y + n.h <= layout.height).toBe(true)
})

test('状态机 TB：自环画在节点左右，标签在环外侧', () => {
  const layout = layoutFlow(
    parse({ type: 'flow', nodes: [{ id: 'a', label: '连接中' }, { id: 'b', label: '已连接' }], edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'b', label: '心跳' }] }) as FlowSpec,
  )
  const b = layout.nodes.get('b')
  const loop = layout.edges.find(e => e.edge.from === 'b' && e.edge.to === 'b')
  if (!b || !loop?.label) throw new Error('缺节点或环')
  expect(loop.points.every(pt => pt.x <= b.x + 0.5)).toBe(true)
  expect(loop.label.x + loop.label.w / 2 <= b.x).toBe(true)
})

test('parseDiagramSpec：自环超过两条、分组 parent 写错 / 绕圈 / 过深时报错', () => {
  const nodes = [{ id: 'a' }]
  const loop = { from: 'a', to: 'a' }
  expect(parseError({ type: 'flow', nodes, edges: [loop, loop, loop] })).toContain('最多 2 条')
  expect(parseError({ type: 'flow', groups: [{ id: 'g', parent: 'zz' }], nodes })).toContain('groups[0].parent "zz" 不在 groups 里')
  expect(parseError({ type: 'flow', groups: [{ id: 'g', parent: 'h' }, { id: 'h', parent: 'g' }], nodes })).toContain('绕回了自己')
  expect(
    parseError({ type: 'flow', groups: [{ id: 'a1' }, { id: 'a2', parent: 'a1' }, { id: 'a3', parent: 'a2' }, { id: 'a4', parent: 'a3' }], nodes }),
  ).toContain('嵌套超过 3 层')
  // 重复的分组 id 只认第一个，不报错（旧回复里有这样写的）
  const dup = parse({ type: 'flow', groups: [{ id: 'g', label: '第一个' }, { id: 'g', label: '第二个' }], nodes: [{ id: 'a', group: 'g' }] }) as FlowSpec
  expect(dup.groups).toEqual([{ id: 'g', label: '第一个', parent: undefined }])
})

// ---------- 部署图：嵌套分组 ----------

const DEPLOY = {
  type: 'flow',
  groups: [
    { id: 'vpc', label: 'VPC' },
    { id: 'h1', label: '主机 app-1', parent: 'vpc' },
    { id: 'h2', label: '主机 db-1', parent: 'vpc' },
    { id: 'pod', label: '容器组', parent: 'h1' },
    { id: 'empty', label: '没有节点的分组' },
  ],
  nodes: [
    { id: 'u', label: '用户', kind: 'user' },
    { id: 'gw', label: 'nginx', group: 'h1' },
    { id: 'api', label: 'api', group: 'pod' },
    { id: 'worker', label: 'worker', group: 'pod' },
    { id: 'db', label: 'PostgreSQL', kind: 'db', group: 'h2' },
    { id: 's3', label: '对象存储', kind: 'external' },
  ],
  edges: [
    { from: 'u', to: 'gw', label: 'HTTPS' },
    { from: 'gw', to: 'api' },
    { from: 'api', to: 'db', label: 'TCP 5432' },
    { from: 'worker', to: 'db' },
    { from: 'worker', to: 's3', style: 'dashed' },
  ],
}

for (const direction of ['TB', 'LR'] as const) {
  test(`部署图 ${direction}：子分组的框在父分组里，节点在自己的各层分组里，组外节点不压任何组框`, () => {
    const spec = parse({ ...DEPLOY, direction }) as FlowSpec
    const layout = layoutFlow(spec)
    const box = new Map(layout.groups.map(g => [g.group.id, g]))
    expect([...box.keys()].sort()).toEqual(['h1', 'h2', 'pod', 'vpc'])
    const parentOf = new Map(spec.groups.map(g => [g.id, g.parent]))
    for (const g of layout.groups) {
      const parent = g.group.parent === undefined ? undefined : box.get(g.group.parent)
      if (parent) expect(inside(g, parent)).toBe(true)
    }
    for (const n of layout.nodes.values()) {
      const chain = new Set<string>()
      for (let id = n.node.group; id !== undefined; id = parentOf.get(id)) chain.add(id)
      for (const g of layout.groups) {
        if (chain.has(g.group.id)) expect(inside(n, g)).toBe(true)
        else expect(overlaps(n, g)).toBe(false)
      }
    }
    // 外层先画，内层的框压在上面
    const ids = layout.groups.map(g => g.group.id)
    expect(ids.indexOf('vpc') < ids.indexOf('h1') && ids.indexOf('h1') < ids.indexOf('pod')).toBe(true)
  })
}

test('部署图：文字版按层缩进列出嵌套分组', () => {
  const text = diagramText(parse(DEPLOY))
  expect(text).toContain('- VPC\n  - 主机 app-1：nginx\n    - 容器组：api、worker\n  - 主机 db-1：PostgreSQL')
})

// ---------- 实体关系图 ----------

const ER = {
  type: 'er',
  title: '订单数据模型',
  entities: [
    { id: 'user', label: 'users', fields: [{ name: 'id', type: 'bigint', key: 'pk' }, 'email'] },
    { id: 'order', label: 'orders', fields: [{ name: 'id', key: 'PK' }, { name: 'user_id', type: 'bigint', key: 'fk' }] },
    { id: 'tag', label: 'tags', fields: [{ name: 'id', key: 'pk' }] },
    { id: 'emp', label: 'employees', fields: [{ name: 'manager_id', key: 'pk,fk' }] },
  ],
  relations: [
    { from: 'user', to: 'order', cardinality: '1:N', label: '下单' },
    { from: 'order', to: 'tag', cardinality: 'n:m' },
    { from: 'emp', to: 'emp', label: '管理' },
  ],
  highlight: ['user', 'order'],
}

test('parseDiagramSpec er：实体、关系、基数、键写错时说明位置', () => {
  expect(parseError({ type: 'er', entities: [] })).toContain('entities 应是非空数组')
  expect(parseError({ type: 'er', entities: [{ id: 'a' }, { id: 'a' }] })).toContain('"a" 重复')
  expect(parseError({ type: 'er', entities: [{ id: 'a' }], relations: [{ from: 'a', to: 'b' }] })).toContain('relations[0].to "b" 不是任何实体的 id')
  expect(parseError({ type: 'er', entities: [{ id: 'a' }], relations: [{ from: 'a', to: 'a', cardinality: '2:3' }] })).toContain('cardinality')
  expect(parseError({ type: 'er', entities: [{ id: 'a', fields: [{ name: 'x', key: 'idx' }] }] })).toContain('fields[0].key')
  expect(parseError({ type: 'er', entities: [{ id: 'a' }], direction: 'RL' })).toContain('direction')
  const spec = parse(ER) as ErSpec
  expect(spec.direction).toBe('LR')
  expect(spec.relations.map(r => `${r.fromCard}:${r.toCard}`)).toEqual(['1:N', 'N:N', '1:N'])
  expect(spec.entities[0]?.fields[1]).toEqual({ name: 'email' })
  expect(spec.entities[1]?.fields[0]?.key).toBe('pk')
  expect(spec.entities[3]?.fields[0]?.key).toBe('pk,fk')
})

test('实体关系图：实体框按字段数加高、互不重叠，连线两端用基数记号，高亮的关系用强调色', () => {
  const spec = parse(ER) as ErSpec
  const layout = layoutEr(spec)
  const nodes = [...layout.nodes.values()]
  for (const p of nodes) for (const q of nodes) if (p !== q) expect(overlaps(p, q)).toBe(false)
  expect((layout.nodes.get('user')?.h ?? 0) > (layout.nodes.get('tag')?.h ?? 0)).toBe(true)
  const svg = renderDiagramSvg(spec)
  expect(svg).toContain('marker-start="url(#oneon)" marker-end="url(#manyon)"')
  expect(svg).toContain('marker-start="url(#many)" marker-end="url(#many)"')
  expect(svg).toContain('>PK FK</text>')
  expect(svg).toContain('>user_id</text>')
  expect(svg).toContain('>bigint</text>')
  expect(svg.match(/class="hl"/g)?.length).toBe(2)
  expect(diagramAlt(spec)).toBe('实体关系图「订单数据模型」：4 个实体（users、orders、tags、employees），3 条关系')
  expect(diagramText(spec)).toContain('- **users**：PK id bigint，email')
  expect(diagramText(spec)).toContain('- users 1—N orders（下单）')
})

test('实体关系图：字段超过上限时只画前面的，末行写还剩几个', () => {
  const fields = Array.from({ length: 25 }, (_, i) => `f${i}`)
  const svg = renderDiagramSvg(parse({ type: 'er', entities: [{ id: 'a', fields }] }))
  expect(svg).toContain('>f18</text>')
  expect(svg).not.toContain('>f19</text>')
  expect(svg).toContain('>…另 6 个字段</text>')
})

test('回复里的 er 图画成 Svg', async ($, on) => {
  engineDrawsText(on)
  const ui = await $.ui.mount({ ...MSG, surface: 'desktop', viewport: { columns: 200, rows: 60 }, props: { text: fence(ER), isFirstOfReply: true } })
  expect(String((await ui.find({ type: 'Svg' }))?.props.alt)).toContain('实体关系图')
  await ui.unmount()
})

// ---------- 看大图 ----------

const VIEWER_PANE = {
  plugin: 'lucid',
  component: 'Pane',
  requestId: 'lucid-viewer',
  props: { title: '看大图', isFocused: false, bodyColumns: 100, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
} as const

test('看大图：点按钮打开侧边面板，面板里按面板宽度画同一张图，放大 / 缩小 / 适应宽度改变画的宽度', async ($, on) => {
  engineDrawsText(on)
  const opened: { id: string; title?: string; columns?: number }[] = []
  on('ui.open', (_, e) => {
    opened.push({ id: e.id, title: e.title, columns: e.columns })
    return { value: { isPlaced: true } } as never
  })
  const msg = await $.ui.mount({ ...MSG, surface: 'desktop', viewport: { columns: 120, rows: 60 }, props: { text: fence(ARCH), isFirstOfReply: true } })
  const inline = String((await msg.find({ type: 'Svg' }))?.props.source)
  await msg.press({ key: 'view0' })
  expect(opened).toEqual([{ id: 'lucid-viewer', title: '看大图：下单链路', columns: 400 }])
  await msg.unmount()

  const pane = await $.ui.mount({ ...VIEWER_PANE, surface: 'desktop' })
  const svgWidth = async () => Number((await pane.find({ type: 'Svg' }))?.props.width)
  // 默认「适应宽度」：不给 Svg 传宽高，只把 SVG 声明的尺寸放大，viewBox 和内容不变，交给面板按宽度收
  const svg = await pane.find({ type: 'Svg' })
  expect(svg?.props.width).toBeUndefined()
  expect(svg?.props.height).toBeUndefined()
  const source = String(svg?.props.source)
  expect(source).toMatch(/^<svg [^>]*width="4000"/)
  expect(source.replace(/<svg\b[^>]*>/, '')).toBe(inline.replace(/<svg\b[^>]*>/, ''))
  expect(/viewBox="[^"]+"/.exec(source)?.[0]).toBe(/viewBox="[^"]+"/.exec(inline)?.[0])
  expect((await pane.find({ type: 'Text', text: /适应宽度/ }))?.text).toBe('适应宽度')
  const fit = 100 * 8 - 16
  await pane.press({ key: 'in' })
  expect(await svgWidth()).toBe(Math.round(fit * 1.5))
  await pane.press({ key: 'in' })
  await pane.press({ key: 'in' })
  await pane.press({ key: 'in' })
  // 最多放大到 4 倍
  expect(await svgWidth()).toBe(fit * 4)
  // 从上限一路缩小，经过 1 附近时归回「适应宽度」
  await pane.press({ key: 'out' })
  await pane.press({ key: 'out' })
  await pane.press({ key: 'out' })
  expect((await pane.find({ type: 'Svg' }))?.props.width).toBeUndefined()
  await pane.press({ key: 'fit' })
  await pane.press({ key: 'out' })
  expect(await svgWidth()).toBe(Math.round(fit / 1.5))
  expect((await pane.find({ type: 'Text', text: /67%/ }))?.text).toContain('67%')
  await pane.unmount()
})

test('看大图：还没选图时面板给出提示；终端里不画图', async ($, on) => {
  engineDrawsText(on)
  on('ui.open', () => ({ value: { isPlaced: true } }) as never)
  const desktop = await $.ui.mount({ ...VIEWER_PANE, surface: 'desktop' })
  expect(await desktop.find({ type: 'Svg' })).toBeUndefined()
  expect((await desktop.find({ type: 'Text', text: /看大图/ }))?.text).toContain('点「看大图」')
  await desktop.unmount()
  // 先在桌面端选一张图，再在终端里看面板：只给文字提示，不画 Svg
  const msg = await $.ui.mount({ ...MSG, surface: 'desktop', viewport: { columns: 120, rows: 60 }, props: { text: fence(ARCH), isFirstOfReply: true } })
  await msg.press({ key: 'view0' })
  await msg.unmount()
  const terminal = await $.ui.mount({ ...VIEWER_PANE, surface: 'terminal' })
  expect(await terminal.find({ type: 'Svg' })).toBeUndefined()
  expect((await terminal.find({ type: 'Text', text: /终端/ }))?.text).toContain('终端里画不了图')
  await terminal.unmount()
})
