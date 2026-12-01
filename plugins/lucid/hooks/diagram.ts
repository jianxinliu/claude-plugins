// 把 ```diagram 代码块（JSON）画成流程图 / 架构图（type: "flow"）或时序图（type: "sequence"）。
// 纯函数，不依赖 DOM / Node；流程图的排版用 dagre（vendor/dagre，MIT），时序图自己排。
// 依据：顺序与关系属于空间型信息，用图比用文字快（docs 里的 R9）；节点不宜过多，
// 工作记忆约 4±1 个组块，所以技能里建议一张图 7 个节点左右，上限这里放宽到 40。

import dagre from '../vendor/dagre/dagre.mjs'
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

// 箭头大小随线宽缩放（markerUnits 默认按线宽算）；高亮线更粗，箭头的基准尺寸相应调小，画出来和普通箭头差不多大。
const MARKERS =
  `<defs>` +
  `<marker id="ah" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path class="arrow" d="M0 0L10 5L0 10z"/></marker>` +
  `<marker id="ahon" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path class="arrow on" d="M0 0L10 5L0 10z"/></marker>` +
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

// 节点文字里的 \n 只在图上分行；写进一行文字（替代说明、终端文字版）时换成空格。
export function flatLabel(label: string): string {
  return label.replace(/\s*\n\s*/g, ' ').trim()
}

export function diagramAlt(spec: DiagramSpec): string {
  if (spec.type === 'flow') {
    const kind = spec.groups.length > 0 ? '架构图' : '流程图'
    return `${kind}${spec.title ? `「${spec.title}」` : ''}：${spec.nodes.length} 个节点（${spec.nodes
      .slice(0, 6)
      .map(n => flatLabel(n.label))
      .join('、')}${spec.nodes.length > 6 ? '等' : ''}），${spec.edges.length} 条连线`
  }
  return `时序图${spec.title ? `「${spec.title}」` : ''}：${spec.actors.join('、')} 之间 ${spec.steps.filter(s => s.kind === 'message').length} 条消息`
}

// ---------- 流程图 / 架构图 ----------
// 排版交给 dagre（成熟的分层布局库，见 vendor/dagre）：分层、减少交叉、节点间距、分组边框、
// 连线折点和连线标签的位置都由它算，标签会占住自己的位置，不压节点和分组标题。
// 这里只负责量好每个节点、标签有多大，再按算出的坐标画。

const NODE_MIN_W = 96
const NODE_MAX_W = 240
const NODE_PAD_X = 16
const NODE_PAD_Y = 12
const LINE_H = 18
const GROUP_PAD = 16
const GROUP_LABEL = 22
const EDGE_LABEL_MAX = 180
const EDGE_LABEL_H = 20

type Pt = { x: number; y: number }

export type PlacedNode = { node: FlowNode; lines: string[]; x: number; y: number; w: number; h: number }
export type PlacedGroup = { group: FlowGroup; index: number; x: number; y: number; w: number; h: number }
export type PlacedEdge = { edge: FlowEdge; points: Pt[]; label?: { text: string; x: number; y: number; w: number } }
export type FlowLayout = {
  nodes: Map<string, PlacedNode>
  groups: PlacedGroup[]
  edges: PlacedEdge[]
  width: number
  height: number
}

// 节点文字按 \n 分行，每行太长就截断。
function nodeLines(label: string): string[] {
  const lines = label
    .split('\n')
    .map(l => l.trim())
    .filter(l => l !== '')
    .map(l => fitText(l, NODE_MAX_W - 2 * NODE_PAD_X))
  return lines.length > 0 ? lines : ['']
}

type Bounds = { x0: number; y0: number; x1: number; y1: number }
const labelBox = (l: { x: number; y: number; w: number }): Bounds => ({ x0: l.x - l.w / 2, y0: l.y - EDGE_LABEL_H / 2, x1: l.x + l.w / 2, y1: l.y + EDGE_LABEL_H / 2 })

// 分组在 dagre 里也是一个节点。名字加一个节点 id 里不会出现的控制字符前缀，免得和模型写的节点 id 撞名。
const groupKey = (id: string) => `\u0001group:${id}`

export function layoutFlow(spec: FlowSpec): FlowLayout {
  const horizontal = spec.direction === 'LR'
  const g = new dagre.graphlib.Graph({ compound: true, multigraph: true })
  // ranksep 要放得下分组标题：组框的上沿和组里第一层节点之间隔一个 ranksep。
  g.setGraph({ rankdir: horizontal ? 'LR' : 'TB', nodesep: 36, ranksep: GROUP_LABEL + 2 * GROUP_PAD, edgesep: 18, marginx: 0, marginy: 0 })
  g.setDefaultEdgeLabel(() => ({}))

  const used = new Set(spec.nodes.flatMap(n => (n.group === undefined ? [] : [n.group])))
  for (const grp of spec.groups) if (used.has(grp.id)) g.setNode(groupKey(grp.id), {})

  const sizes = new Map<string, { lines: string[]; w: number; h: number }>()
  for (const n of spec.nodes) {
    const lines = nodeLines(n.label)
    const textW = Math.max(...lines.map(l => estimateTextWidth(l)))
    const w = Math.max(NODE_MIN_W, Math.min(NODE_MAX_W, textW + 2 * NODE_PAD_X))
    const h = 2 * NODE_PAD_Y + lines.length * LINE_H
    sizes.set(n.id, { lines, w, h })
    g.setNode(n.id, { width: w, height: h })
    if (n.group !== undefined) g.setParent(n.id, groupKey(n.group))
  }

  // 标签的宽度交给 dagre 占位，画的时候用同一个值，两边不会对不上。
  const labelSizes = spec.edges.map(e => {
    if (!e.label) return undefined
    const text = fitText(e.label, EDGE_LABEL_MAX, 12)
    return { text, w: estimateTextWidth(text, 12) + 12 }
  })
  spec.edges.forEach((e, i) => {
    const size = labelSizes[i]
    g.setEdge(e.from, e.to, { width: size?.w ?? 0, height: size ? EDGE_LABEL_H : 0, labelpos: 'c' }, `e${i}`)
  })

  dagre.layout(g)

  const byId = new Map(spec.nodes.map(n => [n.id, n]))
  const nodes = new Map<string, PlacedNode>()
  for (const n of spec.nodes) {
    const at = g.node(n.id)
    const size = sizes.get(n.id)
    if (!at || !size) continue
    nodes.set(n.id, { node: n, lines: size.lines, x: (at.x ?? 0) - size.w / 2, y: (at.y ?? 0) - size.h / 2, w: size.w, h: size.h })
  }

  const edges: PlacedEdge[] = spec.edges.map((e, i) => {
    const at = g.edge(e.from, e.to, `e${i}`)
    const points = (at?.points ?? []).map(p => ({ x: p.x, y: p.y }))
    const size = labelSizes[i]
    const label = size === undefined || at?.x === undefined || at.y === undefined ? undefined : { ...size, x: at.x, y: at.y }
    return { edge: e, points, label }
  })

  // 组框按成员节点和组内连线的标签收紧（dagre 给的组框在上下各多留一层，显得松）。
  // dagre 已保证组外节点不落在它的组框里，收紧后的框在它里面，所以也不会压到组外节点。
  // 标题画在框内上沿，框的上方多留出标题的高度。
  const groups: PlacedGroup[] = []
  spec.groups.forEach((grp, index) => {
    if (!used.has(grp.id)) return
    const inGroup = (id: string) => byId.get(id)?.group === grp.id
    const boxes = [
      ...spec.nodes.filter(n => n.group === grp.id).flatMap(n => {
        const p = nodes.get(n.id)
        return p ? [{ x0: p.x, y0: p.y, x1: p.x + p.w, y1: p.y + p.h }] : []
      }),
      ...edges.flatMap(e =>
        e.label && inGroup(e.edge.from) && inGroup(e.edge.to) ? [labelBox(e.label)] : [],
      ),
    ]
    const x0 = Math.min(...boxes.map(b => b.x0)) - GROUP_PAD
    const y0 = Math.min(...boxes.map(b => b.y0)) - GROUP_PAD - GROUP_LABEL
    const x1 = Math.max(...boxes.map(b => b.x1)) + GROUP_PAD
    const y1 = Math.max(...boxes.map(b => b.y1)) + GROUP_PAD
    // 不为放下标题把框撑宽：撑出去的部分超出 dagre 留的范围，会压到旁边的组外节点。标题太长就按框宽截断。
    groups.push({ group: grp, index, x: x0, y: y0, w: x1 - x0, h: y1 - y0 })
  })

  // 把所有内容挪进画布：左上留边距，上方留标题。
  const boxes = [
    ...[...nodes.values()].map(n => ({ x0: n.x, y0: n.y, x1: n.x + n.w, y1: n.y + n.h })),
    ...groups.map(gr => ({ x0: gr.x, y0: gr.y, x1: gr.x + gr.w, y1: gr.y + gr.h })),
    ...edges.flatMap(e => [
      ...e.points.map(p => ({ x0: p.x, y0: p.y, x1: p.x, y1: p.y })),
      ...(e.label ? [labelBox(e.label)] : []),
    ]),
  ]
  const minX = Math.min(...boxes.map(b => b.x0))
  const minY = Math.min(...boxes.map(b => b.y0))
  const maxX = Math.max(...boxes.map(b => b.x1))
  const maxY = Math.max(...boxes.map(b => b.y1))
  const titleSpace = spec.title ? 34 : 0
  const dx = MARGIN - minX
  const dy = MARGIN + titleSpace - minY
  for (const n of nodes.values()) {
    n.x += dx
    n.y += dy
  }
  for (const gr of groups) {
    gr.x += dx
    gr.y += dy
  }
  for (const e of edges) {
    for (const p of e.points) {
      p.x += dx
      p.y += dy
    }
    if (e.label) {
      e.label.x += dx
      e.label.y += dy
    }
  }
  const titleWidth = spec.title ? estimateTextWidth(spec.title, 17) + 2 * MARGIN : 0
  return { nodes, groups, edges, width: Math.max(titleWidth, maxX - minX + 2 * MARGIN), height: maxY - minY + titleSpace + 2 * MARGIN }
}

function nodeShape(p: PlacedNode, cls: string): string {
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

const CORNER = 12

// 依次连接各点的折线，拐角处用小圆弧过渡。dagre 给的点里包括连线标签的中心，线正好穿过标签；
// 首尾两点落在节点边上，箭头方向沿最后一段。不用样条曲线：它在拐点附近会冲过头，绕出 S 形和小钩。
function roundedPath(points: readonly Pt[]): string {
  const [first] = points
  if (!first) return ''
  let d = `M${f1(first.x)} ${f1(first.y)}`
  for (let i = 1; i < points.length; i++) {
    const p = points[i] as Pt
    const next = points[i + 1]
    if (!next) {
      d += `L${f1(p.x)} ${f1(p.y)}`
      break
    }
    const prev = points[i - 1] as Pt
    const inLen = Math.hypot(p.x - prev.x, p.y - prev.y)
    const outLen = Math.hypot(next.x - p.x, next.y - p.y)
    const r = Math.min(CORNER, inLen / 2, outLen / 2)
    if (r < 0.5) continue
    const a = { x: p.x - ((p.x - prev.x) / inLen) * r, y: p.y - ((p.y - prev.y) / inLen) * r }
    const c = { x: p.x + ((next.x - p.x) / outLen) * r, y: p.y + ((next.y - p.y) / outLen) * r }
    d += `L${f1(a.x)} ${f1(a.y)}Q${f1(p.x)} ${f1(p.y)} ${f1(c.x)} ${f1(c.y)}`
  }
  return d
}

function renderFlow(spec: FlowSpec): string {
  const layout = layoutFlow(spec)
  const hl = new Set(spec.highlight)
  const parts: string[] = []

  if (spec.title) parts.push(`<text class="t title" x="${MARGIN}" y="${MARGIN + 14}">${escapeXml(spec.title)}</text>`)

  // 组框画在最下层。
  for (const gr of layout.groups) {
    const c = gr.index % LIGHT.groups.length
    parts.push(
      `<rect class="g${c}" x="${f1(gr.x)}" y="${f1(gr.y)}" width="${f1(gr.w)}" height="${f1(gr.h)}" rx="10" stroke-width="1"/>` +
        `<text class="gl${c} small b" x="${f1(gr.x + 10)}" y="${f1(gr.y + 16)}">${escapeXml(fitText(gr.group.label, gr.w - 20, 12))}</text>`,
    )
  }

  const labels: string[] = []
  for (const pe of layout.edges) {
    const e = pe.edge
    const on = hl.has(e.from) && hl.has(e.to)
    const dash = e.dashed ? ' stroke-dasharray="6 4"' : ''
    parts.push(
      `<path class="edge${on ? ' on' : ''}" d="${roundedPath(pe.points)}" stroke-width="${on ? 2.2 : 1.5}"${dash} marker-end="url(#${on ? 'ahon' : 'ah'})"/>`,
    )
    if (pe.label) {
      const { x, y, w, text } = pe.label
      labels.push(
        `<rect class="lbl" x="${f1(x - w / 2)}" y="${f1(y - EDGE_LABEL_H / 2)}" width="${f1(w)}" height="${EDGE_LABEL_H}" rx="4"/>` +
          `<text class="t2 small" x="${f1(x)}" y="${f1(y)}" text-anchor="middle" dominant-baseline="central">${escapeXml(text)}</text>`,
      )
    }
  }

  for (const p of layout.nodes.values()) {
    const on = hl.has(p.node.id)
    const cx = p.x + p.w / 2 - (p.node.kind === 'queue' ? 8 : 0)
    const top = p.y + p.h / 2 - ((p.lines.length - 1) * LINE_H) / 2
    const text = p.lines
      .map((l, k) => `<text class="t${on ? ' b' : ''}${k > 0 ? ' t2 small' : ''}" x="${f1(cx)}" y="${f1(top + k * LINE_H)}" text-anchor="middle" dominant-baseline="central">${escapeXml(l)}</text>`)
      .join('')
    parts.push(nodeShape(p, on ? 'hl' : 'node') + text)
  }
  // 连线标签最后画：dagre 已给它们留了位置，最后画只是保证线不压在字上。
  parts.push(...labels)
  return wrapSvg(layout.width, layout.height, parts.join(''))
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
        `<path class="${cls}" d="M${f1(a)} ${f1(y)}H${f1(a + 36)}V${f1(y + 18)}H${f1(a + 2)}" stroke-width="${s.highlight ? 2.2 : 1.5}"${dash} marker-end="${marker}"/>` +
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
