import type { On } from 'claude-code'
import { expect, test } from 'claude-code/testing'
import { layoutFlow, parseDiagramSpec, renderDiagramSvg } from '../hooks/diagram'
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

test('流程图：节点分层不重叠，同组节点的层连续（组框不交叠），回头的边不参与分层', () => {
  const spec = parse(ARCH) as FlowSpec
  const { items } = layoutFlow(spec)
  const at = (id: string) => items.get(id)
  expect(at('user')?.rank).toBe(0)
  expect(at('order')?.rank).toBe(1)
  expect(at('stock')?.rank).toBe(2)
  expect(at('db')?.rank).toBe(3)
  // 每层的节点在 y 方向不重叠
  const real = [...items.values()].filter(it => it.node)
  for (const p of real) {
    for (const q of real) {
      if (p === q) continue
      const overlap = p.x < q.x + q.w && q.x < p.x + p.w && p.y < q.y + q.h && q.y < p.y + p.h
      expect(overlap).toBe(false)
    }
  }
})

test('流程图：跨层的边经过中间层的虚拟点，不从节点上穿过', () => {
  const spec = parse(ARCH) as FlowSpec
  const { items, routes } = layoutFlow(spec)
  // order(1) → db(3) 跨了一层，中间有一个虚拟点，且它不和 stock 重叠
  const route = routes[2] ?? []
  expect(route).toHaveLength(1)
  const dummy = items.get(route[0] ?? '')
  const stock = items.get('stock')
  expect(dummy?.rank).toBe(2)
  if (!dummy || !stock) throw new Error('缺节点')
  expect(dummy.x + dummy.w <= stock.x || stock.x + stock.w <= dummy.x).toBe(true)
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

test('流程图 LR：rank 轴沿 x 展开', () => {
  const spec = parse({ type: 'flow', direction: 'LR', nodes: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }] }) as FlowSpec
  const { items } = layoutFlow(spec)
  const xs = ['a', 'b', 'c'].map(id => items.get(id)?.x ?? 0)
  const ys = ['a', 'b', 'c'].map(id => items.get(id)?.y ?? 0)
  expect(xs[0]! < xs[1]! && xs[1]! < xs[2]!).toBe(true)
  expect(new Set(ys).size).toBe(1)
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
