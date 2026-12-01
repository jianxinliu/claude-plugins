import type { On } from 'claude-code'
import { expect, test } from 'claude-code/testing'
import { diagramAlt, layoutFlow, parseDiagramSpec, renderDiagramSvg } from '../hooks/diagram'
import type { DiagramSpec, FlowSpec } from '../hooks/diagram'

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
  expect(parseError({ type: 'tree' })).toContain('"flow" 或 "sequence"')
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
