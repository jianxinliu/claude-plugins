// 把 ```diagram 代码块（JSON）画成流程图 / 架构图（type: "flow"）或时序图（type: "sequence"）。
// 纯函数，不依赖 DOM / Node；排版是简化的分层布局（Sugiyama 的思路），不引第三方库。
// 依据：顺序与关系属于空间型信息，用图比用文字快（docs 里的 R9）；节点不宜过多，
// 工作记忆约 4±1 个组块，所以技能里建议一张图 7 个节点左右，上限这里放宽到 40。

import { escapeXml, estimateTextWidth, f1, fitText, FONT } from './svg'

export type NodeKind = 'box' | 'db' | 'user' | 'external' | 'queue'
const NODE_KINDS: readonly NodeKind[] = ['box', 'db', 'user', 'external', 'queue']

export type FlowNode = { id: string; label: string; kind: NodeKind; group?: string }
export type FlowEdge = { from: string; to: string; label?: string; dashed: boolean }
export type FlowGroup = { id: string; label: string }

export type FlowSpec = {
  type: 'flow'
  title?: string
  direction: 'TB' | 'LR'
  nodes: FlowNode[]
  edges: FlowEdge[]
  groups: FlowGroup[]
  highlight: string[]
}

export type SeqStep =
  | { kind: 'message'; from: string; to: string; text: string; reply: boolean; highlight: boolean }
  | { kind: 'note'; over: string[]; text: string }

export type SequenceSpec = {
  type: 'sequence'
  title?: string
  actors: string[]
  steps: SeqStep[]
  autonumber: boolean
}

export type DiagramSpec = FlowSpec | SequenceSpec

export const MAX_NODES = 40
export const MAX_EDGES = 80
export const MAX_ACTORS = 8
export const MAX_STEPS = 60

export type DiagramParse = { ok: true; spec: DiagramSpec } | { ok: false; error: string }

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v : undefined)

export function parseDiagramSpec(source: string): DiagramParse {
  let value: unknown
  try {
    value = JSON.parse(source)
  } catch (err) {
    return { ok: false, error: `JSON 解析失败：${(err as Error).message}` }
  }
  if (!isObj(value)) return { ok: false, error: '顶层应是对象 {type, ...}' }
  if (value.type === 'flow') return parseFlow(value)
  if (value.type === 'sequence') return parseSequence(value)
  return { ok: false, error: `type 应为 "flow" 或 "sequence"，实际是 ${JSON.stringify(value.type)}` }
}

function parseFlow(v: Obj): DiagramParse {
  if (!Array.isArray(v.nodes) || v.nodes.length === 0) return { ok: false, error: 'nodes 应是非空数组' }
  if (v.nodes.length > MAX_NODES) {
    return { ok: false, error: `nodes 有 ${v.nodes.length} 个，超过上限 ${MAX_NODES}，请拆成几张图` }
  }
  const groups: FlowGroup[] = []
  if (v.groups !== undefined) {
    if (!Array.isArray(v.groups)) return { ok: false, error: 'groups 应是数组' }
    for (const [i, g] of v.groups.entries()) {
      const id = isObj(g) ? str(g.id) : undefined
      if (!isObj(g) || id === undefined) return { ok: false, error: `groups[${i}] 应是 {id, label}` }
      groups.push({ id, label: str(g.label) ?? id })
    }
  }
  const groupIds = new Set(groups.map(g => g.id))
  const nodes: FlowNode[] = []
  const ids = new Set<string>()
  for (const [i, n] of v.nodes.entries()) {
    const id = isObj(n) ? str(n.id) : undefined
    if (!isObj(n) || id === undefined) return { ok: false, error: `nodes[${i}] 应是 {id, label}` }
    if (ids.has(id)) return { ok: false, error: `nodes[${i}].id "${id}" 重复` }
    ids.add(id)
    const kind = n.kind === undefined ? 'box' : n.kind
    if (!NODE_KINDS.includes(kind as NodeKind)) {
      return { ok: false, error: `nodes[${i}].kind 应为 ${NODE_KINDS.join(' / ')} 之一，实际是 ${JSON.stringify(n.kind)}` }
    }
    const group = n.group === undefined ? undefined : str(n.group)
    if (n.group !== undefined && (group === undefined || !groupIds.has(group))) {
      return { ok: false, error: `nodes[${i}].group ${JSON.stringify(n.group)} 不在 groups 里` }
    }
    nodes.push({ id, label: str(n.label) ?? id, kind: kind as NodeKind, group })
  }
  const edges: FlowEdge[] = []
  if (v.edges !== undefined) {
    if (!Array.isArray(v.edges)) return { ok: false, error: 'edges 应是数组' }
    if (v.edges.length > MAX_EDGES) return { ok: false, error: `edges 有 ${v.edges.length} 条，超过上限 ${MAX_EDGES}` }
    for (const [i, e] of v.edges.entries()) {
      if (!isObj(e)) return { ok: false, error: `edges[${i}] 应是 {from, to, label?}` }
      for (const end of ['from', 'to'] as const) {
        const id = str(e[end])
        if (id === undefined || !ids.has(id)) {
          return { ok: false, error: `edges[${i}].${end} ${JSON.stringify(e[end])} 不是任何节点的 id` }
        }
      }
      edges.push({ from: e.from as string, to: e.to as string, label: str(e.label), dashed: e.style === 'dashed' })
    }
  }
  let highlight: string[] = []
  if (v.highlight !== undefined) {
    if (!Array.isArray(v.highlight)) return { ok: false, error: 'highlight 应是节点 id 组成的数组' }
    const bad = v.highlight.find(h => typeof h !== 'string' || !ids.has(h))
    if (bad !== undefined) return { ok: false, error: `highlight 里的 ${JSON.stringify(bad)} 不是任何节点的 id` }
    highlight = v.highlight as string[]
  }
  const direction = v.direction === 'LR' ? 'LR' : 'TB'
  if (v.direction !== undefined && v.direction !== 'LR' && v.direction !== 'TB') {
    return { ok: false, error: `direction 应为 "TB" 或 "LR"，实际是 ${JSON.stringify(v.direction)}` }
  }
  return { ok: true, spec: { type: 'flow', title: str(v.title), direction, nodes, edges, groups, highlight } }
}

function parseSequence(v: Obj): DiagramParse {
  if (!Array.isArray(v.actors) || v.actors.length < 2) return { ok: false, error: 'actors 应是至少 2 个名字的数组' }
  if (v.actors.length > MAX_ACTORS) return { ok: false, error: `actors 有 ${v.actors.length} 个，超过上限 ${MAX_ACTORS}` }
  const actors = v.actors.map(String)
  if (new Set(actors).size !== actors.length) return { ok: false, error: 'actors 里有重复的名字' }
  const known = new Set(actors)
  if (!Array.isArray(v.messages) || v.messages.length === 0) return { ok: false, error: 'messages 应是非空数组' }
  if (v.messages.length > MAX_STEPS) return { ok: false, error: `messages 有 ${v.messages.length} 条，超过上限 ${MAX_STEPS}` }
  const steps: SeqStep[] = []
  for (const [i, m] of v.messages.entries()) {
    if (!isObj(m)) return { ok: false, error: `messages[${i}] 应是 {from, to, text} 或 {note, over}` }
    if (m.note !== undefined) {
      const over = (Array.isArray(m.over) ? m.over : [m.over]).map(String)
      const bad = over.find(a => !known.has(a))
      if (bad !== undefined || over.length === 0 || over.length > 2) {
        return { ok: false, error: `messages[${i}].over 应是 1 到 2 个 actors 里的名字，实际是 ${JSON.stringify(m.over)}` }
      }
      steps.push({ kind: 'note', over, text: String(m.note) })
      continue
    }
    for (const end of ['from', 'to'] as const) {
      if (typeof m[end] !== 'string' || !known.has(m[end] as string)) {
        return { ok: false, error: `messages[${i}].${end} ${JSON.stringify(m[end])} 不在 actors 里` }
      }
    }
    steps.push({
      kind: 'message',
      from: m.from as string,
      to: m.to as string,
      text: typeof m.text === 'string' ? m.text : '',
      reply: m.reply === true,
      highlight: m.highlight === true,
    })
  }
  return { ok: true, spec: { type: 'sequence', title: str(v.title), actors, steps, autonumber: v.autonumber === true } }
}

// ---------- 配色 ----------

const LIGHT = {
  surface: '#fcfcfb',
  node: '#f3f2ee',
  ink: '#0b0b0b',
  ink2: '#52514e',
  line: '#898781',
  accent: '#eb6834',
  accentFill: '#fdeee7',
  groups: ['#2a78d6', '#1baf7a', '#6250d6', '#eda100', '#e87ba4', '#008300'],
}
const DARK = {
  surface: '#1a1a19',
  node: '#262624',
  ink: '#f0efec',
  ink2: '#c3c2b7',
  line: '#898781',
  accent: '#d95926',
  accentFill: '#3a2219',
  groups: ['#3987e5', '#199e70', '#9085e9', '#c98500', '#d55181', '#0ca30c'],
}

function themeCss(t: typeof LIGHT): string {
  const groups = t.groups.map((c, i) => `.g${i}{fill:${c};fill-opacity:.07;stroke:${c};stroke-opacity:.55}.gl${i}{fill:${c}}`).join('')
  return (
    `.t{fill:${t.ink}}.t2{fill:${t.ink2}}` +
    `.node{fill:${t.node};stroke:${t.line}}.hl{fill:${t.accentFill};stroke:${t.accent}}` +
    `.edge{stroke:${t.line};fill:none}.edge.on{stroke:${t.accent}}.arrow{fill:${t.line}}.arrow.on{fill:${t.accent}}` +
    `.lbl{fill:${t.surface}}.life{stroke:${t.line}}.note{fill:${t.node};stroke:${t.line}}` +
    `.num{fill:${t.ink2}}.numt{fill:${t.surface}}${groups}`
  )
}

const STYLE =
  `<style>text{font-family:system-ui,-apple-system,"PingFang SC",sans-serif;font-size:${FONT}px}` +
  `.title{font-size:17px;font-weight:600}.b{font-weight:600}.small{font-size:12px}${themeCss(LIGHT)}` +
  `@media (prefers-color-scheme:dark){${themeCss(DARK)}}</style>`

const MARKERS =
  `<defs>` +
  `<marker id="ah" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path class="arrow" d="M0 0L10 5L0 10z"/></marker>` +
  `<marker id="ahon" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path class="arrow on" d="M0 0L10 5L0 10z"/></marker>` +
  `</defs>`

const MAX_SVG_CHARS = 120_000
const MARGIN = 24

function wrapSvg(width: number, height: number, body: string): string {
  const w = Math.ceil(width)
  const h = Math.ceil(height)
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">` +
    STYLE +
    MARKERS +
    // 底色默认透明，图落在回复的背景上；导出成文件时由 export.ts 补上浅色底。
    `<rect class="bg" x="0" y="0" width="${w}" height="${h}" fill="none"/>` +
    body +
    `</svg>`
  if (svg.length > MAX_SVG_CHARS) throw new Error(`生成的 SVG 有 ${svg.length} 个字符，超过上限 ${MAX_SVG_CHARS}，请拆小`)
  return svg
}

export function renderDiagramSvg(spec: DiagramSpec): string {
  return spec.type === 'flow' ? renderFlow(spec) : renderSequence(spec)
}

export function diagramAlt(spec: DiagramSpec): string {
  if (spec.type === 'flow') {
    const kind = spec.groups.length > 0 ? '架构图' : '流程图'
    return `${kind}${spec.title ? `「${spec.title}」` : ''}：${spec.nodes.length} 个节点（${spec.nodes
      .slice(0, 6)
      .map(n => n.label)
      .join('、')}${spec.nodes.length > 6 ? '等' : ''}），${spec.edges.length} 条连线`
  }
  return `时序图${spec.title ? `「${spec.title}」` : ''}：${spec.actors.join('、')} 之间 ${spec.steps.filter(s => s.kind === 'message').length} 条消息`
}

// ---------- 流程图 / 架构图 ----------

const NODE_MIN_W = 96
const NODE_MAX_W = 220
const NODE_H = 42
const GROUP_PAD = 14
const GROUP_LABEL = 20
const DUMMY_SIZE = 14
const BULGE = 34

// 一个排版单元：真实节点，或长连线在中间层插入的虚拟点（让连线从节点之间穿过去，而不是压在节点上）。
type Item = {
  id: string
  node?: FlowNode
  group: number
  rank: number
  order: number
  w: number
  h: number
  x: number
  y: number
  label: string
}

export type FlowLayout = {
  items: Map<string, Item>
  // 每条边经过的虚拟点，按从起点到终点的顺序。
  routes: string[][]
  width: number
  height: number
}

// 在有向图里找回边（成环的那几条），分层时把它们反过来算。
function backEdges(nodes: readonly string[], edges: readonly { a: string; b: string }[]): Set<number> {
  const out = new Map<string, number[]>()
  edges.forEach((e, i) => out.set(e.a, [...(out.get(e.a) ?? []), i]))
  const state = new Map<string, 'visiting' | 'done'>()
  const back = new Set<number>()
  const visit = (id: string) => {
    state.set(id, 'visiting')
    for (const ei of out.get(id) ?? []) {
      const to = edges[ei]?.b ?? ''
      const st = state.get(to)
      if (st === 'visiting') back.add(ei)
      else if (st === undefined) visit(to)
    }
    state.set(id, 'done')
  }
  for (const n of nodes) if (!state.has(n)) visit(n)
  return back
}

// 最长路径分层：层号 = 所有前驱层号的最大值 + 1。edges 必须无环。
function longestPath(nodes: readonly string[], edges: readonly { a: string; b: string }[]): Map<string, number> {
  const preds = new Map<string, string[]>()
  for (const e of edges) preds.set(e.b, [...(preds.get(e.b) ?? []), e.a])
  const rank = new Map<string, number>()
  const rankOf = (id: string): number => {
    const known = rank.get(id)
    if (known !== undefined) return known
    rank.set(id, 0)
    const r = Math.max(-1, ...(preds.get(id) ?? []).map(rankOf)) + 1
    rank.set(id, r)
    return r
  }
  for (const n of nodes) rankOf(n)
  return rank
}

export function layoutFlow(spec: FlowSpec): FlowLayout {
  const ids = spec.nodes.map(n => n.id)
  const raw = spec.edges.map(e => ({ a: e.from, b: e.to })).filter(e => e.a !== e.b)
  const nodeBack = backEdges(ids, raw)
  const dag = raw.map((e, i) => (nodeBack.has(i) ? { a: e.b, b: e.a } : e))

  // 分组的节点占一段连续的层（一个「带」），组框在层方向上就不会互相交叠。
  // 不在组里的节点各自算一个单元。单元之间先排出先后，再在各单元内部分层。
  const groupIndex = new Map(spec.groups.map((g, i) => [g.id, i]))
  const byId = new Map(spec.nodes.map(n => [n.id, n]))
  const unitOf = (id: string) => {
    const g = byId.get(id)?.group
    return g === undefined ? `node:${id}` : `group:${g}`
  }
  const units = [...new Set(ids.map(unitOf))]
  const unitEdges = dag.map(e => ({ a: unitOf(e.a), b: unitOf(e.b) })).filter(e => e.a !== e.b)
  const unitBack = backEdges(units, unitEdges)
  const unitRank = longestPath(units, unitEdges.map((e, i) => (unitBack.has(i) ? { a: e.b, b: e.a } : e)))
  const innerRank = longestPath(ids, dag.filter(e => unitOf(e.a) === unitOf(e.b)))
  const bandCount = Math.max(...units.map(u => unitRank.get(u) ?? 0)) + 1
  const bandHeight = Array.from({ length: bandCount }, () => 1)
  for (const id of ids) {
    const band = unitRank.get(unitOf(id)) ?? 0
    bandHeight[band] = Math.max(bandHeight[band] ?? 1, (innerRank.get(id) ?? 0) + 1)
  }
  const bandStart: number[] = []
  bandHeight.reduce((acc, h, i) => ((bandStart[i] = acc), acc + h), 0)
  const rankOf = (id: string) => (bandStart[unitRank.get(unitOf(id)) ?? 0] ?? 0) + (innerRank.get(id) ?? 0)

  const items = new Map<string, Item>()
  for (const n of spec.nodes) {
    const label = fitText(n.label, NODE_MAX_W - 24)
    const w = Math.max(NODE_MIN_W, Math.min(NODE_MAX_W, estimateTextWidth(label) + 32))
    const group = n.group === undefined ? -1 : (groupIndex.get(n.group) ?? -1)
    items.set(n.id, { id: n.id, node: n, group, rank: rankOf(n.id), order: 0, w, h: NODE_H, x: 0, y: 0, label })
  }

  // 向下跨了不止一层的边，在中间每层插一个虚拟点；同组内的边，虚拟点也算在组里。
  const adjDown = new Map<string, string[]>()
  const adjUp = new Map<string, string[]>()
  const link = (a: string, b: string) => {
    adjDown.set(a, [...(adjDown.get(a) ?? []), b])
    adjUp.set(b, [...(adjUp.get(b) ?? []), a])
  }
  const routes: string[][] = spec.edges.map((e, i) => {
    const a = items.get(e.from)
    const b = items.get(e.to)
    if (!a || !b || e.from === e.to || b.rank <= a.rank) return []
    const sameGroup = a.group === b.group && a.group >= 0
    const chain: string[] = []
    let prev = a.id
    for (let r = a.rank + 1; r < b.rank; r++) {
      const id = `~${i}:${r}`
      items.set(id, { id, group: sameGroup ? a.group : -1, rank: r, order: 0, w: DUMMY_SIZE, h: DUMMY_SIZE, x: 0, y: 0, label: '' })
      link(prev, id)
      chain.push(id)
      prev = id
    }
    link(prev, b.id)
    return chain
  })

  const layerCount = Math.max(...[...items.values()].map(it => it.rank)) + 1
  const layers: Item[][] = Array.from({ length: layerCount }, () => [])
  for (const it of items.values()) layers[it.rank]?.push(it)
  // 层内排序：先按分组（同组挨在一起），组内按相邻层的重心，来回扫几遍减少交叉。
  const setOrder = () => layers.forEach(layer => layer.forEach((it, i) => (it.order = i)))
  layers.forEach(layer => layer.sort((p, q) => p.group - q.group))
  setOrder()
  const bary = (it: Item, adj: Map<string, string[]>) => {
    const ns = adj.get(it.id) ?? []
    return ns.length === 0 ? it.order : ns.reduce((s, id) => s + (items.get(id)?.order ?? 0), 0) / ns.length
  }
  for (let sweep = 0; sweep < 6; sweep++) {
    const down = sweep % 2 === 0
    for (let k = 0; k < layerCount; k++) {
      const r = down ? k : layerCount - 1 - k
      const layer = layers[r] ?? []
      const adj = down ? adjUp : adjDown
      const keyed = layer.map(it => ({ it, b: bary(it, adj) }))
      keyed.sort((p, q) => p.it.group - q.it.group || p.b - q.b)
      layers[r] = keyed.map(k2 => k2.it)
      setOrder()
    }
  }

  // 两个轴：rank 轴（层与层之间）和 order 轴（同一层里并排）。TB 时 rank 轴是 y，LR 时是 x。
  const horizontal = spec.direction === 'LR'
  const hasGroups = spec.groups.length > 0
  const rankGap = horizontal ? 84 : hasGroups ? 76 : 60
  const orderGap = horizontal ? 22 : 28
  // 横向排时组标签在框的上沿，占的是 order 轴方向，相邻两组之间要多留出标签的高度。
  const groupGap = GROUP_PAD * 2 + 12 + (horizontal ? GROUP_LABEL : 0)
  const onRank = (it: Item) => (horizontal ? it.w : it.h)
  const onOrder = (it: Item) => (horizontal ? it.h : it.w)

  const offsets = layers.map(layer => {
    let cursor = 0
    let prev: Item | undefined
    return layer.map(it => {
      if (prev) cursor += it.group !== prev.group ? groupGap : orderGap
      const at = cursor
      cursor += onOrder(it)
      prev = it
      return { at, end: cursor }
    })
  })
  const extents = offsets.map(o => o[o.length - 1]?.end ?? 0)
  const maxExtent = Math.max(...extents)
  const rankSizes = layers.map(layer => Math.max(0, ...layer.filter(it => it.node).map(onRank)))

  const titleSpace = spec.title ? 32 : 0
  const firstHasGroup = (layers[0] ?? []).some(it => it.node !== undefined && it.group >= 0)
  const groupTop = hasGroups && (horizontal || firstHasGroup) ? GROUP_PAD + GROUP_LABEL : 0
  const orderStart = MARGIN + (hasGroups ? GROUP_PAD : 0) + (horizontal ? titleSpace + groupTop : 0)
  let rankCursor = MARGIN + (horizontal ? (hasGroups ? GROUP_PAD : 0) : titleSpace + groupTop)
  layers.forEach((layer, r) => {
    const shift = (maxExtent - (extents[r] ?? 0)) / 2
    const size = rankSizes[r] ?? 0
    layer.forEach((it, o) => {
      const along = orderStart + (offsets[r]?.[o]?.at ?? 0) + shift
      const across = rankCursor + (size - onRank(it)) / 2
      if (horizontal) {
        it.x = across
        it.y = along
      } else {
        it.x = along
        it.y = across
      }
    })
    rankCursor += size + rankGap
  })
  rankCursor -= rankGap

  const pad = MARGIN + (hasGroups ? GROUP_PAD : 0)
  // 向上回头的边绕到外侧，画布要给它留出位置。
  const hasBackward = spec.edges.some(e => {
    const a = items.get(e.from)
    const b = items.get(e.to)
    return a && b && b.rank < a.rank - 1
  })
  const room = hasBackward ? BULGE + 20 : 0
  const titleWidth = spec.title ? estimateTextWidth(spec.title, 17) + 2 * MARGIN : 0
  const width = Math.max(titleWidth, horizontal ? rankCursor + pad : orderStart + maxExtent + pad + room)
  const height = horizontal ? orderStart + maxExtent + pad + room : rankCursor + pad
  return { items, routes, width, height }
}

function nodeShape(p: Item & { node: FlowNode }, cls: string): string {
  const { x, y, w, h } = p
  switch (p.node.kind) {
    case 'db': {
      const ry = 6
      return (
        `<path class="${cls}" stroke-width="1.5" d="M${f1(x)} ${f1(y + ry)}A${f1(w / 2)} ${ry} 0 0 1 ${f1(x + w)} ${f1(y + ry)}V${f1(y + h - ry)}A${f1(w / 2)} ${ry} 0 0 1 ${f1(x)} ${f1(y + h - ry)}Z"/>` +
        `<path class="${cls}" fill="none" stroke-width="1.5" d="M${f1(x)} ${f1(y + ry)}A${f1(w / 2)} ${ry} 0 0 0 ${f1(x + w)} ${f1(y + ry)}"/>`
      )
    }
    case 'user':
      return `<rect class="${cls}" stroke-width="1.5" x="${f1(x)}" y="${f1(y)}" width="${f1(w)}" height="${h}" rx="${h / 2}"/>`
    case 'external':
      return `<rect class="${cls}" stroke-width="1.5" stroke-dasharray="5 4" x="${f1(x)}" y="${f1(y)}" width="${f1(w)}" height="${h}" rx="8"/>`
    case 'queue':
      return (
        `<rect class="${cls}" stroke-width="1.5" x="${f1(x)}" y="${f1(y)}" width="${f1(w)}" height="${h}" rx="4"/>` +
        `<path class="${cls}" fill="none" stroke-width="1.5" d="M${f1(x + w - 10)} ${f1(y)}V${f1(y + h)}M${f1(x + w - 16)} ${f1(y)}V${f1(y + h)}"/>`
      )
    default:
      return `<rect class="${cls}" stroke-width="1.5" x="${f1(x)}" y="${f1(y)}" width="${f1(w)}" height="${h}" rx="8"/>`
  }
}

type Pt = { x: number; y: number }
type Side = 'top' | 'bottom' | 'left' | 'right'

// 同一侧连出多条边时，把连接点沿这一侧错开，避免箭头叠在一起。
function anchor(p: Item, side: Side, index: number, count: number): Pt {
  const frac = (index + 1) / (count + 1)
  if (side === 'top') return { x: p.x + p.w * frac, y: p.y }
  if (side === 'bottom') return { x: p.x + p.w * frac, y: p.y + p.h }
  if (side === 'left') return { x: p.x, y: p.y + p.h * frac }
  return { x: p.x + p.w, y: p.y + p.h * frac }
}

const center = (p: Item): Pt => ({ x: p.x + p.w / 2, y: p.y + p.h / 2 })

// 依次经过各点的平滑曲线：每段两端的切线沿 rank 轴方向，看起来像从上一层「流」到下一层。
function smoothPath(points: readonly Pt[], horizontal: boolean): string {
  const [first, ...rest] = points
  if (!first) return ''
  let d = `M${f1(first.x)} ${f1(first.y)}`
  let prev = first
  for (const p of rest) {
    const c1 = horizontal ? { x: (prev.x + p.x) / 2, y: prev.y } : { x: prev.x, y: (prev.y + p.y) / 2 }
    const c2 = horizontal ? { x: (prev.x + p.x) / 2, y: p.y } : { x: p.x, y: (prev.y + p.y) / 2 }
    d += `C${f1(c1.x)} ${f1(c1.y)} ${f1(c2.x)} ${f1(c2.y)} ${f1(p.x)} ${f1(p.y)}`
    prev = p
  }
  return d
}

function renderFlow(spec: FlowSpec): string {
  const { items, routes, width, height } = layoutFlow(spec)
  const horizontal = spec.direction === 'LR'
  const hl = new Set(spec.highlight)
  const nodes = [...items.values()].filter((it): it is Item & { node: FlowNode } => it.node !== undefined)
  const parts: string[] = []

  if (spec.title) parts.push(`<text class="t title" x="${MARGIN}" y="${MARGIN + 14}">${escapeXml(spec.title)}</text>`)

  // 组框画在最下层。
  spec.groups.forEach((g, i) => {
    const members = nodes.filter(p => p.node.group === g.id)
    if (members.length === 0) return
    const x0 = Math.min(...members.map(p => p.x)) - GROUP_PAD
    const y0 = Math.min(...members.map(p => p.y)) - GROUP_PAD - GROUP_LABEL
    const x1 = Math.max(...members.map(p => p.x + p.w)) + GROUP_PAD
    const y1 = Math.max(...members.map(p => p.y + p.h)) + GROUP_PAD
    const c = i % LIGHT.groups.length
    parts.push(
      `<rect class="g${c}" x="${f1(x0)}" y="${f1(y0)}" width="${f1(x1 - x0)}" height="${f1(y1 - y0)}" rx="10" stroke-width="1"/>` +
        `<text class="gl${c} small b" x="${f1(x0 + 10)}" y="${f1(y0 + 15)}">${escapeXml(fitText(g.label, x1 - x0 - 20, 12))}</text>`,
    )
  })

  // 每条边从哪一侧出、从哪一侧进。
  const sides = spec.edges.map((e): [Side, Side] | undefined => {
    const a = items.get(e.from)
    const b = items.get(e.to)
    if (!a || !b || e.from === e.to) return undefined
    if (b.rank === a.rank - 1) return horizontal ? ['left', 'right'] : ['top', 'bottom']
    if (b.rank < a.rank) return horizontal ? ['bottom', 'bottom'] : ['right', 'right']
    if (b.rank === a.rank) {
      const forward = a.order < b.order
      if (horizontal) return forward ? ['bottom', 'top'] : ['top', 'bottom']
      return forward ? ['right', 'left'] : ['left', 'right']
    }
    return horizontal ? ['right', 'left'] : ['bottom', 'top']
  })
  // 连接点按对端（或第一个虚拟点）的位置排序，减少交叉。
  const slots = new Map<string, { edge: number; toward: Pt }[]>()
  spec.edges.forEach((e, i) => {
    const s = sides[i]
    const a = items.get(e.from)
    const b = items.get(e.to)
    if (!s || !a || !b) return
    const route = routes[i] ?? []
    const nearA = items.get(route[0] ?? e.to) ?? b
    const nearB = items.get(route[route.length - 1] ?? e.from) ?? a
    const ka = `${e.from}:${s[0]}`
    const kb = `${e.to}:${s[1]}`
    slots.set(ka, [...(slots.get(ka) ?? []), { edge: i, toward: center(nearA) }])
    slots.set(kb, [...(slots.get(kb) ?? []), { edge: i, toward: center(nearB) }])
  })
  for (const list of slots.values()) list.sort((p, q) => (horizontal ? p.toward.y - q.toward.y : p.toward.x - q.toward.x))
  const slotOf = (key: string, edge: number) => {
    const list = slots.get(key) ?? []
    return { index: list.findIndex(s => s.edge === edge), count: list.length }
  }

  const labels: string[] = []
  spec.edges.forEach((e, i) => {
    const a = items.get(e.from)
    const b = items.get(e.to)
    if (!a || !b) return
    const on = hl.has(e.from) && hl.has(e.to)
    const marker = on ? 'url(#ahon)' : 'url(#ah)'
    const dash = e.dashed ? ' stroke-dasharray="6 4"' : ''
    let d: string
    let mid: Pt
    const s = sides[i]
    if (e.from === e.to || !s) {
      // 自环：从右侧绕出去再回来。
      const p = { x: a.x + a.w, y: a.y + a.h * 0.3 }
      const q = { x: a.x + a.w, y: a.y + a.h * 0.75 }
      d = `M${f1(p.x)} ${f1(p.y)}C${f1(p.x + 40)} ${f1(p.y - 16)} ${f1(q.x + 40)} ${f1(q.y + 16)} ${f1(q.x)} ${f1(q.y)}`
      mid = { x: p.x + 34, y: (p.y + q.y) / 2 }
    } else {
      const sa = slotOf(`${e.from}:${s[0]}`, i)
      const sb = slotOf(`${e.to}:${s[1]}`, i)
      const p = anchor(a, s[0], sa.index, sa.count)
      const q = anchor(b, s[1], sb.index, sb.count)
      if (b.rank === a.rank - 1) {
        d = smoothPath([p, q], horizontal)
        mid = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 }
      } else if (b.rank < a.rank) {
        // 跨多层回头的边绕到这几层所有节点的外侧，不压在中间的节点上。
        const between = nodes.filter(n => n.rank >= b.rank && n.rank <= a.rank)
        if (horizontal) {
          const y = Math.max(...between.map(n => n.y + n.h)) + BULGE
          d = `M${f1(p.x)} ${f1(p.y)}C${f1(p.x)} ${f1(y)} ${f1(q.x)} ${f1(y)} ${f1(q.x)} ${f1(q.y)}`
          mid = { x: (p.x + q.x) / 2, y: y - BULGE * 0.25 }
        } else {
          const x = Math.max(...between.map(n => n.x + n.w)) + BULGE
          d = `M${f1(p.x)} ${f1(p.y)}C${f1(x)} ${f1(p.y)} ${f1(x)} ${f1(q.y)} ${f1(q.x)} ${f1(q.y)}`
          mid = { x: x - BULGE * 0.25, y: (p.y + q.y) / 2 }
        }
      } else if (b.rank === a.rank) {
        d = smoothPath([p, q], !horizontal)
        mid = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 }
      } else {
        const via = (routes[i] ?? []).map(id => items.get(id)).filter((it): it is Item => it !== undefined).map(center)
        const points = [p, ...via, q]
        d = smoothPath(points, horizontal)
        // 标签放在第一段的中点：那一段在两层之间的空隙里，不会压到节点。
        const next = points[1] ?? q
        mid = { x: (p.x + next.x) / 2, y: (p.y + next.y) / 2 }
      }
    }
    parts.push(`<path class="edge${on ? ' on' : ''}" d="${d}" stroke-width="${on ? 2.2 : 1.5}"${dash} marker-end="${marker}"/>`)
    if (e.label) {
      const text = fitText(e.label, 160, 12)
      const w = estimateTextWidth(text, 12) + 10
      labels.push(
        `<rect class="lbl" x="${f1(mid.x - w / 2)}" y="${f1(mid.y - 10)}" width="${f1(w)}" height="18" rx="4"/>` +
          `<text class="t2 small" x="${f1(mid.x)}" y="${f1(mid.y + 3)}" text-anchor="middle">${escapeXml(text)}</text>`,
      )
    }
  })

  for (const p of nodes) {
    const on = hl.has(p.node.id)
    parts.push(
      nodeShape(p, on ? 'hl' : 'node') +
        `<text class="t${on ? ' b' : ''}" x="${f1(p.x + p.w / 2 - (p.node.kind === 'queue' ? 8 : 0))}" y="${f1(p.y + p.h / 2)}" text-anchor="middle" dominant-baseline="central">${escapeXml(p.label)}</text>`,
    )
  }
  // 连线标签最后画，压在节点和线上面，保证读得到。
  parts.push(...labels)
  return wrapSvg(width, height, parts.join(''))
}

// ---------- 时序图 ----------

const ROW = 44
const ACTOR_H = 36

export function renderSequence(spec: SequenceSpec): string {
  const n = spec.actors.length
  const col = new Map(spec.actors.map((a, i) => [a, i]))
  const actorW = spec.actors.map(a => Math.max(90, Math.min(200, estimateTextWidth(a) + 28)))

  // 相邻两列的间距至少放得下跨过它们的消息文字；跨多列的消息把缺口平摊到经过的每个间隔。
  const gaps = Array.from({ length: Math.max(0, n - 1) }, (_, i) => Math.max(150, ((actorW[i] ?? 0) + (actorW[i + 1] ?? 0)) / 2 + 30))
  const numberW = spec.autonumber ? 24 : 0
  spec.steps.forEach(s => {
    if (s.kind !== 'message' || s.from === s.to) return
    const a = col.get(s.from) ?? 0
    const b = col.get(s.to) ?? 0
    const lo = Math.min(a, b)
    const hi = Math.max(a, b)
    const need = estimateTextWidth(fitText(s.text, 360, 13), 13) + 36 + numberW
    const have = gaps.slice(lo, hi).reduce((x, y) => x + y, 0)
    if (need > have) for (let k = lo; k < hi; k++) gaps[k] = (gaps[k] ?? 0) + (need - have) / (hi - lo)
  })
  const selfLoopRoom = spec.steps.some(s => s.kind === 'message' && s.from === s.to && col.get(s.from) === n - 1) ? 160 : 0

  const xs: number[] = []
  let x = MARGIN + (actorW[0] ?? 0) / 2
  for (let i = 0; i < n; i++) {
    xs.push(x)
    x += gaps[i] ?? 0
  }
  const width = (xs[n - 1] ?? 0) + (actorW[n - 1] ?? 0) / 2 + MARGIN + selfLoopRoom

  const parts: string[] = []
  let y = MARGIN
  if (spec.title) {
    parts.push(`<text class="t title" x="${MARGIN}" y="${y + 14}">${escapeXml(spec.title)}</text>`)
    y += 34
  }
  const actorTop = y
  y += ACTOR_H + 26

  const body: string[] = []
  let number = 0
  for (const s of spec.steps) {
    if (s.kind === 'note') {
      const cols = s.over.map(a => col.get(a) ?? 0)
      // 便签至少盖住所跨的生命线，文字长时向两边加宽，但不超出画布。
      const lo = Math.min(...cols.map(c => xs[c] ?? 0))
      const hi = Math.max(...cols.map(c => xs[c] ?? 0))
      const half = Math.max((hi - lo) / 2 + 60, (estimateTextWidth(s.text, 13) + 28) / 2)
      const mid = (lo + hi) / 2
      const left = Math.max(MARGIN / 2, mid - half)
      const right = Math.min(width - MARGIN / 2, mid + half)
      const text = fitText(s.text, right - left - 16, 13)
      body.push(
        `<rect class="note" x="${f1(left)}" y="${f1(y - 14)}" width="${f1(right - left)}" height="28" rx="6" stroke-width="1"/>` +
          `<text class="t2 small" x="${f1((left + right) / 2)}" y="${f1(y)}" text-anchor="middle" dominant-baseline="central">${escapeXml(text)}</text>`,
      )
      y += ROW
      continue
    }
    number++
    const a = xs[col.get(s.from) ?? 0] ?? 0
    const b = xs[col.get(s.to) ?? 0] ?? 0
    const cls = `edge${s.highlight ? ' on' : ''}`
    const marker = s.highlight ? 'url(#ahon)' : 'url(#ah)'
    const dash = s.reply ? ' stroke-dasharray="6 4"' : ''
    const label = `${spec.autonumber ? `${number}. ` : ''}${s.text}`
    const textCls = `t small${s.highlight ? ' b' : ''}`
    if (s.from === s.to) {
      body.push(
        `<path class="${cls}" d="M${f1(a)} ${f1(y)}H${f1(a + 36)}V${f1(y + 18)}H${f1(a + 2)}" stroke-width="1.5"${dash} marker-end="${marker}"/>` +
          `<text class="${textCls}" x="${f1(a + 44)}" y="${f1(y + 13)}">${escapeXml(fitText(label, 150, 13))}</text>`,
      )
      y += ROW + 14
      continue
    }
    const dir = b > a ? 1 : -1
    body.push(
      `<path class="${cls}" d="M${f1(a)} ${f1(y)}H${f1(b - dir * 2)}" stroke-width="${s.highlight ? 2.2 : 1.5}"${dash} marker-end="${marker}"/>` +
        `<text class="${textCls}" x="${f1((a + b) / 2)}" y="${f1(y - 8)}" text-anchor="middle">${escapeXml(fitText(label, Math.abs(b - a) - 16, 13))}</text>`,
    )
    y += ROW
  }
  const lifeEnd = y - ROW / 2 + 8
  const height = lifeEnd + MARGIN

  spec.actors.forEach((a, i) => {
    const cx = xs[i] ?? 0
    const w = actorW[i] ?? 0
    parts.push(
      `<line class="life" x1="${f1(cx)}" x2="${f1(cx)}" y1="${actorTop + ACTOR_H}" y2="${f1(lifeEnd)}" stroke-width="1" stroke-dasharray="4 4"/>` +
        `<rect class="node" x="${f1(cx - w / 2)}" y="${actorTop}" width="${f1(w)}" height="${ACTOR_H}" rx="8" stroke-width="1.5"/>` +
        `<text class="t b" x="${f1(cx)}" y="${actorTop + ACTOR_H / 2}" text-anchor="middle" dominant-baseline="central">${escapeXml(fitText(a, w - 16))}</text>`,
    )
  })
  parts.push(...body)
  return wrapSvg(width, height, parts.join(''))
}
