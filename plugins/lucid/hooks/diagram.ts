// 把 ```diagram 代码块（JSON）画成流程图 / 架构图 / 状态机 / 部署图（type: "flow"）、时序图（type: "sequence"）
// 或实体关系图（type: "er"）。
// 纯函数，不依赖 DOM / Node；流程图的排版用 dagre（vendor/dagre，MIT），时序图自己排。
// 依据：顺序与关系属于空间型信息，用图比用文字快（docs 里的 R9）；节点不宜过多，
// 工作记忆约 4±1 个组块，所以技能里建议一张图 7 个节点左右，上限这里放宽到 40。

import dagre from '../vendor/dagre/dagre.mjs'
import { escapeXml, estimateTextWidth, f1, fitText, FONT } from './svg'

// start / end 是状态机的初始、终止状态：画成实心圆和靶心圆，文字只用在替代说明和终端文字版里。
export type NodeKind = 'box' | 'db' | 'user' | 'external' | 'queue' | 'start' | 'end'
const NODE_KINDS: readonly NodeKind[] = ['box', 'db', 'user', 'external', 'queue', 'start', 'end']
const isCircle = (k: NodeKind) => k === 'start' || k === 'end'

export type FlowNode = { id: string; label: string; kind: NodeKind; group?: string }
export type FlowEdge = { from: string; to: string; label?: string; dashed: boolean }
// parent 让分组嵌套（部署图：网络里套主机、主机里套容器）。
export type FlowGroup = { id: string; label: string; parent?: string }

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

export type ErKey = 'pk' | 'fk' | 'pk,fk'
export type ErField = { name: string; type?: string; key?: ErKey }
export type ErEntity = { id: string; label: string; fields: ErField[] }
export type ErCard = '1' | 'N'
export type ErRelation = { from: string; to: string; fromCard: ErCard; toCard: ErCard; label?: string; dashed: boolean }

export type ErSpec = {
  type: 'er'
  title?: string
  direction: 'TB' | 'LR'
  entities: ErEntity[]
  relations: ErRelation[]
  highlight: string[]
}

export type DiagramSpec = FlowSpec | SequenceSpec | ErSpec

export const MAX_NODES = 40
export const MAX_EDGES = 80
export const MAX_ACTORS = 8
export const MAX_STEPS = 60
export const MAX_GROUP_DEPTH = 3
export const MAX_FIELDS = 20
// 同一节点最多两条指回自己的连线：分别画在节点两侧。
export const MAX_SELF_LOOPS = 2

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
  if (value.type === 'er') return parseEr(value)
  return { ok: false, error: `type 应为 "flow"、"sequence" 或 "er"，实际是 ${JSON.stringify(value.type)}` }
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
      if (!isObj(g) || id === undefined) return { ok: false, error: `groups[${i}] 应是 {id, label, parent?}` }
      // 重复的 id 只认第一个：0.9.0 及以前容忍重复，旧回复里这样写的图升级后要照样画得出来。
      if (groups.some(x => x.id === id)) continue
      groups.push({ id, label: str(g.label) ?? id, parent: str(g.parent) })
    }
  }
  const groupIds = new Set(groups.map(g => g.id))
  const groupError = checkGroupParents(groups, groupIds)
  if (groupError) return { ok: false, error: groupError }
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
  const loopError = checkSelfLoops(edges)
  if (loopError) return { ok: false, error: loopError }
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

function checkGroupParents(groups: readonly FlowGroup[], ids: ReadonlySet<string>): string | undefined {
  const parentOf = new Map(groups.map(g => [g.id, g.parent]))
  for (const [i, g] of groups.entries()) {
    if (g.parent === undefined) continue
    if (!ids.has(g.parent)) return `groups[${i}].parent ${JSON.stringify(g.parent)} 不在 groups 里`
    let depth = 1
    for (let p: string | undefined = g.parent; p !== undefined; p = parentOf.get(p)) {
      if (p === g.id) return `groups[${i}] "${g.id}" 的 parent 绕回了自己`
      depth++
      if (depth > MAX_GROUP_DEPTH) return `groups[${i}] "${g.id}" 嵌套超过 ${MAX_GROUP_DEPTH} 层，请拆图`
    }
  }
  return undefined
}

function checkSelfLoops(edges: readonly { from: string; to: string }[]): string | undefined {
  const count = new Map<string, number>()
  for (const e of edges) if (e.from === e.to) count.set(e.from, (count.get(e.from) ?? 0) + 1)
  for (const [id, n] of count) {
    if (n > MAX_SELF_LOOPS) return `节点 "${id}" 有 ${n} 条指回自己的连线，最多 ${MAX_SELF_LOOPS} 条，请把标签合并`
  }
  return undefined
}

function parseErKey(v: unknown): ErKey | undefined | null {
  if (v === undefined) return undefined
  if (typeof v !== 'string') return null
  const k = v.toLowerCase()
  const pk = k.includes('pk')
  const fk = k.includes('fk')
  if (k.replace(/pk|fk|[\s,，/+]/g, '') !== '' || (!pk && !fk)) return null
  return pk && fk ? 'pk,fk' : pk ? 'pk' : 'fk'
}

function parseCard(v: unknown): [ErCard, ErCard] | undefined {
  if (v === undefined) return ['1', 'N']
  if (typeof v !== 'string') return undefined
  const m = /^\s*(1|n|m)\s*:\s*(1|n|m)\s*$/i.exec(v)
  if (!m) return undefined
  const card = (x: string): ErCard => (x === '1' ? '1' : 'N')
  return [card(m[1] as string), card(m[2] as string)]
}

function parseEr(v: Obj): DiagramParse {
  if (!Array.isArray(v.entities) || v.entities.length === 0) return { ok: false, error: 'entities 应是非空数组' }
  if (v.entities.length > MAX_NODES) {
    return { ok: false, error: `entities 有 ${v.entities.length} 个，超过上限 ${MAX_NODES}，请拆成几张图` }
  }
  const entities: ErEntity[] = []
  const ids = new Set<string>()
  for (const [i, en] of v.entities.entries()) {
    const id = isObj(en) ? str(en.id) : undefined
    if (!isObj(en) || id === undefined) return { ok: false, error: `entities[${i}] 应是 {id, label?, fields?}` }
    if (ids.has(id)) return { ok: false, error: `entities[${i}].id "${id}" 重复` }
    ids.add(id)
    const fields: ErField[] = []
    if (en.fields !== undefined) {
      if (!Array.isArray(en.fields)) return { ok: false, error: `entities[${i}].fields 应是数组` }
      for (const [j, f] of en.fields.entries()) {
        if (typeof f === 'string' && f.trim() !== '') {
          fields.push({ name: f })
          continue
        }
        const name = isObj(f) ? str(f.name) : undefined
        if (!isObj(f) || name === undefined) return { ok: false, error: `entities[${i}].fields[${j}] 应是字段名或 {name, type?, key?}` }
        const key = parseErKey(f.key)
        if (key === null) return { ok: false, error: `entities[${i}].fields[${j}].key 应为 "pk"、"fk" 或 "pk,fk"，实际是 ${JSON.stringify(f.key)}` }
        fields.push({ name, type: str(f.type), key })
      }
    }
    entities.push({ id, label: str(en.label) ?? id, fields })
  }
  const relations: ErRelation[] = []
  if (v.relations !== undefined) {
    if (!Array.isArray(v.relations)) return { ok: false, error: 'relations 应是数组' }
    if (v.relations.length > MAX_EDGES) return { ok: false, error: `relations 有 ${v.relations.length} 条，超过上限 ${MAX_EDGES}` }
    for (const [i, r] of v.relations.entries()) {
      if (!isObj(r)) return { ok: false, error: `relations[${i}] 应是 {from, to, cardinality?, label?}` }
      for (const end of ['from', 'to'] as const) {
        const id = str(r[end])
        if (id === undefined || !ids.has(id)) {
          return { ok: false, error: `relations[${i}].${end} ${JSON.stringify(r[end])} 不是任何实体的 id` }
        }
      }
      const card = parseCard(r.cardinality)
      if (!card) {
        return { ok: false, error: `relations[${i}].cardinality 应为 "1:1"、"1:N"、"N:1" 或 "N:M"，实际是 ${JSON.stringify(r.cardinality)}` }
      }
      relations.push({ from: r.from as string, to: r.to as string, fromCard: card[0], toCard: card[1], label: str(r.label), dashed: r.style === 'dashed' })
    }
  }
  const loopError = checkSelfLoops(relations)
  if (loopError) return { ok: false, error: loopError.replace('节点', '实体') }
  let highlight: string[] = []
  if (v.highlight !== undefined) {
    if (!Array.isArray(v.highlight)) return { ok: false, error: 'highlight 应是实体 id 组成的数组' }
    const bad = v.highlight.find(h => typeof h !== 'string' || !ids.has(h))
    if (bad !== undefined) return { ok: false, error: `highlight 里的 ${JSON.stringify(bad)} 不是任何实体的 id` }
    highlight = v.highlight as string[]
  }
  if (v.direction !== undefined && v.direction !== 'LR' && v.direction !== 'TB') {
    return { ok: false, error: `direction 应为 "TB" 或 "LR"，实际是 ${JSON.stringify(v.direction)}` }
  }
  // 实体框是竖长的表格，默认从左往右排更省纵向空间。
  const direction = v.direction === 'TB' ? 'TB' : 'LR'
  return { ok: true, spec: { type: 'er', title: str(v.title), direction, entities, relations, highlight } }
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
    `.num{fill:${t.ink2}}.numt{fill:${t.surface}}.dot{fill:${t.ink}}.dot.on{fill:${t.accent}}` +
    `.key{fill:${t.accent}}.sep{stroke:${t.line}}.mk{stroke:${t.line};fill:none}.mk.on{stroke:${t.accent}}${groups}`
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
  // 实体关系图的基数：「一」是一道竖线，「多」是鸟爪。按用户坐标定大小，不随线宽缩放；尖端（x=14）落在实体框边上。
  ['', 'on']
    .map(
      on =>
        `<marker id="one${on}" viewBox="0 0 14 14" refX="14" refY="7" markerWidth="14" markerHeight="14" markerUnits="userSpaceOnUse" orient="auto-start-reverse"><path class="mk${on ? ' on' : ''}" stroke-width="1.5" d="M8 1V13"/></marker>` +
        `<marker id="many${on}" viewBox="0 0 14 14" refX="14" refY="7" markerWidth="14" markerHeight="14" markerUnits="userSpaceOnUse" orient="auto-start-reverse"><path class="mk${on ? ' on' : ''}" stroke-width="1.5" d="M2 7L14 1M2 7L14 13M2 1V13"/></marker>`,
    )
    .join('') +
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
  if (spec.type === 'flow') return renderFlow(spec)
  if (spec.type === 'er') return renderEr(spec)
  return renderSequence(spec)
}

// 节点文字里的 \n 只在图上分行；写进一行文字（替代说明、终端文字版）时换成空格。
export function flatLabel(label: string): string {
  return label.replace(/\s*\n\s*/g, ' ').trim()
}

export function diagramAlt(spec: DiagramSpec): string {
  if (spec.type === 'er') {
    return `实体关系图${spec.title ? `「${spec.title}」` : ''}：${spec.entities.length} 个实体（${spec.entities
      .slice(0, 6)
      .map(e => e.label)
      .join('、')}${spec.entities.length > 6 ? '等' : ''}），${spec.relations.length} 条关系`
  }
  if (spec.type === 'flow') {
    const kind = spec.nodes.some(n => isCircle(n.kind)) ? '状态图' : spec.groups.length > 0 ? '架构图' : '流程图'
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

// 指回自己的连线不交给 dagre（它给的折点会落到节点外面乱飞），这里自己画成节点侧边的小环：
// LR 时画在节点上下（左右是进出的连线），TB 时画在左右。给 dagre 的节点尺寸按环和标签对称加大，
// 中心不变，dagre 就会为它们留出位置；连线端点最后再按节点真实大小收回到边上。
const LOOP = 30
// 环两条腿之间的半宽，节点太窄时按节点尺寸缩小。
const LOOP_HALF = 20
const LOOP_GAP = 4
const CIRCLE = 22

type Measured = { lines: string[]; w: number; h: number }

function measureNode(n: FlowNode): Measured {
  if (isCircle(n.kind)) return { lines: [], w: CIRCLE, h: CIRCLE }
  const lines = nodeLines(n.label)
  const textW = Math.max(...lines.map(l => estimateTextWidth(l)))
  const w = Math.max(NODE_MIN_W, Math.min(NODE_MAX_W, textW + 2 * NODE_PAD_X))
  return { lines, w, h: 2 * NODE_PAD_Y + lines.length * LINE_H }
}

// 从 inside 点沿着指向 outside 点的方向，求和节点外形的交点。
function clipToNode(p: PlacedNode, inside: Pt, outside: Pt): Pt {
  const cx = p.x + p.w / 2
  const cy = p.y + p.h / 2
  const dx = outside.x - inside.x
  const dy = outside.y - inside.y
  const len = Math.hypot(dx, dy)
  if (len < 1e-6) return { x: cx, y: cy }
  if (isCircle(p.node.kind)) {
    const r = p.w / 2
    return { x: cx + (dx / len) * r, y: cy + (dy / len) * r }
  }
  const sx = dx === 0 ? Infinity : p.w / 2 / Math.abs(dx)
  const sy = dy === 0 ? Infinity : p.h / 2 / Math.abs(dy)
  const s = Math.min(sx, sy)
  return { x: cx + dx * s, y: cy + dy * s }
}

export function layoutFlow(spec: FlowSpec, measure: (n: FlowNode) => Measured = measureNode): FlowLayout {
  const horizontal = spec.direction === 'LR'
  const g = new dagre.graphlib.Graph({ compound: true, multigraph: true })
  // ranksep 要放得下分组标题：组框的上沿和组里第一层节点之间隔一个 ranksep。
  // LR 时组框的上沿落在 dagre 的「同层间距」方向：组的边界在 dagre 里是宽度为 0 的占位点，
  // 和真实节点隔 nodesep/2 + edgesep/2，两层嵌套的边界之间隔 edgesep。每层组框收紧后要在上方放一行标题
  // （GROUP_PAD + GROUP_LABEL），所以这两个间距都要放得下它，否则组外节点会压到组框上。
  const hasGroups = spec.nodes.some(n => n.group !== undefined)
  const groupRoom = GROUP_PAD + GROUP_LABEL + 4
  const nodesep = horizontal && hasGroups ? groupRoom : 36
  const edgesep = horizontal && hasGroups ? groupRoom : 18
  g.setGraph({ rankdir: horizontal ? 'LR' : 'TB', nodesep, ranksep: GROUP_LABEL + 2 * GROUP_PAD, edgesep, marginx: 0, marginy: 0 })
  g.setDefaultEdgeLabel(() => ({}))

  const groupById = new Map(spec.groups.map(grp => [grp.id, grp]))
  // 有节点、或子分组里有节点的分组才画。
  const used = new Set<string>()
  for (const n of spec.nodes) {
    for (let id = n.group; id !== undefined && !used.has(id); id = groupById.get(id)?.parent) used.add(id)
  }
  for (const grp of spec.groups) if (used.has(grp.id)) g.setNode(groupKey(grp.id), {})
  for (const grp of spec.groups) {
    if (used.has(grp.id) && grp.parent !== undefined) g.setParent(groupKey(grp.id), groupKey(grp.parent))
  }

  // 标签的宽度交给 dagre 占位，画的时候用同一个值，两边不会对不上。
  const labelSizes = spec.edges.map(e => {
    if (!e.label) return undefined
    const text = fitText(e.label, EDGE_LABEL_MAX, 12)
    return { text, w: estimateTextWidth(text, 12) + 12 }
  })

  // 每个节点的自环，按出现顺序分到两侧。
  const loops = new Map<string, number[]>()
  spec.edges.forEach((e, i) => {
    if (e.from === e.to) loops.set(e.from, [...(loops.get(e.from) ?? []), i])
  })
  // 环在一侧要占的厚度：LR 画在上下，占环高 + 半个标签高；TB 画在左右，占环宽 + 间隙 + 标签宽。
  const loopDepth = (i: number) => {
    const size = labelSizes[i]
    return horizontal ? LOOP + (size ? EDGE_LABEL_H / 2 + LOOP_GAP : 0) : LOOP + (size ? LOOP_GAP + size.w : 0)
  }

  const sizes = new Map<string, Measured>()
  for (const n of spec.nodes) {
    const size = measure(n)
    sizes.set(n.id, size)
    let { w, h } = size
    const mine = loops.get(n.id) ?? []
    if (mine.length > 0) {
      const depth = Math.max(...mine.map(loopDepth))
      if (horizontal) {
        h += 2 * depth
        w = Math.max(w, ...mine.map(i => (labelSizes[i]?.w ?? 0) + 8), 2 * LOOP_HALF + 16)
      } else {
        w += 2 * depth
        h = Math.max(h, 2 * LOOP_HALF)
      }
    }
    g.setNode(n.id, { width: w, height: h })
    if (n.group !== undefined) g.setParent(n.id, groupKey(n.group))
  }

  spec.edges.forEach((e, i) => {
    if (e.from === e.to) return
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
  // 节点被加大过（有自环）或是圆形时，dagre 算的端点落在加大后的框或外接方框上，收回到真实外形的边上。
  const needsClip = (id: string) => loops.has(id) || isCircle(byId.get(id)?.kind ?? 'box')

  const edges: PlacedEdge[] = spec.edges.map((e, i) => {
    const size = labelSizes[i]
    if (e.from === e.to) {
      const p = nodes.get(e.from)
      if (!p) return { edge: e, points: [] }
      const side = (loops.get(e.from) ?? []).indexOf(i) === 0 ? -1 : 1
      return { edge: e, ...selfLoop(p, side, horizontal, size) }
    }
    const at = g.edge(e.from, e.to, `e${i}`)
    const points = (at?.points ?? []).map(p => ({ x: p.x, y: p.y }))
    const from = nodes.get(e.from)
    const to = nodes.get(e.to)
    if (points.length >= 2 && from && needsClip(e.from)) {
      const center = { x: from.x + from.w / 2, y: from.y + from.h / 2 }
      points[0] = clipToNode(from, center, points[1] as Pt)
    }
    if (points.length >= 2 && to && needsClip(e.to)) {
      const center = { x: to.x + to.w / 2, y: to.y + to.h / 2 }
      points[points.length - 1] = clipToNode(to, center, points[points.length - 2] as Pt)
    }
    const label = size === undefined || at?.x === undefined || at.y === undefined ? undefined : { ...size, x: at.x, y: at.y }
    return { edge: e, points, label }
  })

  // 组框按成员节点（连同自环）、组内连线的标签、子分组的框收紧（dagre 给的组框在上下各多留一层，显得松）。
  // 由内向外算：先算最深的子分组，外层再把它装进去。标题画在框内上沿，框的上方多留出标题的高度。
  const depthOf = (id: string) => {
    let d = 0
    for (let p = groupById.get(id)?.parent; p !== undefined; p = groupById.get(p)?.parent) d++
    return d
  }
  const within = (groupId: string, nodeGroup: string | undefined) => {
    for (let id = nodeGroup; id !== undefined; id = groupById.get(id)?.parent) if (id === groupId) return true
    return false
  }
  const nodeBox = (p: PlacedNode): Bounds => {
    const box = { x0: p.x, y0: p.y, x1: p.x + p.w, y1: p.y + p.h }
    for (const e of edges) {
      if (e.edge.from !== p.node.id || e.edge.to !== p.node.id) continue
      for (const pt of e.points) {
        box.x0 = Math.min(box.x0, pt.x)
        box.y0 = Math.min(box.y0, pt.y)
        box.x1 = Math.max(box.x1, pt.x)
        box.y1 = Math.max(box.y1, pt.y)
      }
      if (e.label) {
        const b = labelBox(e.label)
        box.x0 = Math.min(box.x0, b.x0)
        box.y0 = Math.min(box.y0, b.y0)
        box.x1 = Math.max(box.x1, b.x1)
        box.y1 = Math.max(box.y1, b.y1)
      }
    }
    return box
  }
  const placedGroups = new Map<string, PlacedGroup>()
  const order = spec.groups.map((grp, index) => ({ grp, index })).filter(({ grp }) => used.has(grp.id))
  for (const { grp, index } of [...order].sort((a, b) => depthOf(b.grp.id) - depthOf(a.grp.id))) {
    const boxes = [
      ...spec.nodes.filter(n => n.group === grp.id).flatMap(n => {
        const p = nodes.get(n.id)
        return p ? [nodeBox(p)] : []
      }),
      ...edges.flatMap(e =>
        e.label && e.edge.from !== e.edge.to && within(grp.id, byId.get(e.edge.from)?.group) && within(grp.id, byId.get(e.edge.to)?.group)
          ? [labelBox(e.label)]
          : [],
      ),
      ...spec.groups.flatMap(child => {
        const pg = child.parent === grp.id ? placedGroups.get(child.id) : undefined
        return pg ? [{ x0: pg.x, y0: pg.y, x1: pg.x + pg.w, y1: pg.y + pg.h }] : []
      }),
    ]
    if (boxes.length === 0) continue
    const x0 = Math.min(...boxes.map(b => b.x0)) - GROUP_PAD
    const y0 = Math.min(...boxes.map(b => b.y0)) - GROUP_PAD - GROUP_LABEL
    const x1 = Math.max(...boxes.map(b => b.x1)) + GROUP_PAD
    const y1 = Math.max(...boxes.map(b => b.y1)) + GROUP_PAD
    // 不为放下标题把框撑宽：撑出去的部分超出 dagre 留的范围，会压到旁边的组外节点。标题太长就按框宽截断。
    placedGroups.set(grp.id, { group: grp, index, x: x0, y: y0, w: x1 - x0, h: y1 - y0 })
  }
  // 外层先画、内层后画，内层的框和标题压在外层上面。
  const groups = order.flatMap(({ grp }) => {
    const pg = placedGroups.get(grp.id)
    return pg ? [pg] : []
  }).sort((a, b) => depthOf(a.group.id) - depthOf(b.group.id))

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

// 自环的折点和标签位置。side = -1 画在上方（LR）或左侧（TB），1 画在下方或右侧。
function selfLoop(p: PlacedNode, side: -1 | 1, horizontal: boolean, size: { text: string; w: number } | undefined): Pick<PlacedEdge, 'points' | 'label'> {
  const cx = p.x + p.w / 2
  const cy = p.y + p.h / 2
  const half = Math.min(LOOP_HALF, (horizontal ? p.w : p.h) / 4)
  if (horizontal) {
    const edgeY = side < 0 ? p.y : p.y + p.h
    const farY = edgeY + side * LOOP
    const points = [
      { x: cx - half, y: edgeY },
      { x: cx - half, y: farY },
      { x: cx + half, y: farY },
      { x: cx + half, y: edgeY },
    ]
    // 标签压在环的外沿上，和其他连线一样线穿过标签中心。
    return { points, label: size ? { ...size, x: cx, y: farY } : undefined }
  }
  const edgeX = side < 0 ? p.x : p.x + p.w
  const farX = edgeX + side * LOOP
  const points = [
    { x: edgeX, y: cy - half },
    { x: farX, y: cy - half },
    { x: farX, y: cy + half },
    { x: edgeX, y: cy + half },
  ]
  return { points, label: size ? { ...size, x: farX + side * (LOOP_GAP + size.w / 2), y: cy } : undefined }
}

function nodeShape(p: PlacedNode, cls: string): string {
  const { x, y, w, h } = p
  const cx = x + w / 2
  const cy = y + h / 2
  switch (p.node.kind) {
    case 'start':
      return `<circle class="dot${cls === 'hl' ? ' on' : ''}" cx="${f1(cx)}" cy="${f1(cy)}" r="${f1(w / 2 - 2)}"/>`
    case 'end':
      return (
        `<circle class="${cls}" stroke-width="1.5" cx="${f1(cx)}" cy="${f1(cy)}" r="${f1(w / 2)}"/>` +
        `<circle class="dot${cls === 'hl' ? ' on' : ''}" cx="${f1(cx)}" cy="${f1(cy)}" r="${f1(w / 2 - 5)}"/>`
      )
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

// ---------- 实体关系图 ----------
// 实体画成表格：表头是实体名，下面每行一个字段（左边 PK / FK，中间字段名，右边类型）。
// 排版借用流程图的 dagre 排法，只把节点尺寸换成表格的大小；连线两端用鸟爪记号标基数。

const ER_HEAD = 32
const ER_ROW = 22
const ER_PAD = 10
const ER_KEY_W = 26
const ER_MIN_W = 140
const ER_MAX_W = 340

type ErRow = { key?: string; name: string; type?: string; more?: boolean }

function erRows(en: ErEntity): ErRow[] {
  const keyText = (k?: ErKey) => (k === 'pk' ? 'PK' : k === 'fk' ? 'FK' : k === 'pk,fk' ? 'PK FK' : undefined)
  const rows: ErRow[] = en.fields.map(f => ({ key: keyText(f.key), name: f.name, type: f.type }))
  if (rows.length <= MAX_FIELDS) return rows
  return [...rows.slice(0, MAX_FIELDS - 1), { name: `…另 ${rows.length - MAX_FIELDS + 1} 个字段`, more: true }]
}

function erSize(en: ErEntity): Measured {
  const rows = erRows(en)
  const keyW = rows.some(r => r.key) ? (rows.some(r => r.key === 'PK FK') ? ER_KEY_W + 22 : ER_KEY_W) : 0
  const rowW = rows.map(r => keyW + estimateTextWidth(r.name, 13) + (r.type ? 16 + estimateTextWidth(r.type, 12) : 0) + 2 * ER_PAD)
  const w = Math.max(ER_MIN_W, Math.min(ER_MAX_W, Math.max(estimateTextWidth(en.label) + 2 * ER_PAD + 8, ...rowW)))
  return { lines: [en.label], w, h: ER_HEAD + rows.length * ER_ROW + (rows.length > 0 ? 6 : 0) }
}

export function layoutEr(spec: ErSpec): FlowLayout {
  const flow: FlowSpec = {
    type: 'flow',
    title: spec.title,
    direction: spec.direction,
    nodes: spec.entities.map(e => ({ id: e.id, label: e.label, kind: 'box' })),
    edges: spec.relations.map(r => ({ from: r.from, to: r.to, label: r.label, dashed: r.dashed })),
    groups: [],
    highlight: spec.highlight,
  }
  const byId = new Map(spec.entities.map(e => [e.id, e]))
  return layoutFlow(flow, n => erSize(byId.get(n.id) as ErEntity))
}

function renderEr(spec: ErSpec): string {
  const layout = layoutEr(spec)
  const hl = new Set(spec.highlight)
  const byId = new Map(spec.entities.map(e => [e.id, e]))
  const parts: string[] = []
  if (spec.title) parts.push(`<text class="t title" x="${MARGIN}" y="${MARGIN + 14}">${escapeXml(spec.title)}</text>`)

  const labels: string[] = []
  layout.edges.forEach((pe, i) => {
    const r = spec.relations[i] as ErRelation
    const on = hl.has(r.from) && hl.has(r.to)
    const m = (c: ErCard) => `url(#${c === '1' ? 'one' : 'many'}${on ? 'on' : ''})`
    const dash = r.dashed ? ' stroke-dasharray="6 4"' : ''
    parts.push(
      `<path class="edge${on ? ' on' : ''}" d="${roundedPath(pe.points)}" stroke-width="${on ? 2.2 : 1.5}"${dash} marker-start="${m(r.fromCard)}" marker-end="${m(r.toCard)}"/>`,
    )
    if (pe.label) {
      const { x, y, w, text } = pe.label
      labels.push(
        `<rect class="lbl" x="${f1(x - w / 2)}" y="${f1(y - EDGE_LABEL_H / 2)}" width="${f1(w)}" height="${EDGE_LABEL_H}" rx="4"/>` +
          `<text class="t2 small" x="${f1(x)}" y="${f1(y)}" text-anchor="middle" dominant-baseline="central">${escapeXml(text)}</text>`,
      )
    }
  })

  for (const p of layout.nodes.values()) {
    const en = byId.get(p.node.id)
    if (!en) continue
    const on = hl.has(en.id)
    const cls = on ? 'hl' : 'node'
    const rows = erRows(en)
    const keyW = rows.some(r => r.key) ? (rows.some(r => r.key === 'PK FK') ? ER_KEY_W + 22 : ER_KEY_W) : 0
    const out = [
      `<rect class="${cls}" stroke-width="${on ? 2 : 1.5}" x="${f1(p.x)}" y="${f1(p.y)}" width="${f1(p.w)}" height="${f1(p.h)}" rx="6"/>`,
      `<text class="t b" x="${f1(p.x + p.w / 2)}" y="${f1(p.y + ER_HEAD / 2)}" text-anchor="middle" dominant-baseline="central">${escapeXml(fitText(en.label, p.w - 2 * ER_PAD))}</text>`,
    ]
    if (rows.length > 0) out.push(`<path class="sep" stroke-width="1" d="M${f1(p.x)} ${f1(p.y + ER_HEAD)}H${f1(p.x + p.w)}"/>`)
    rows.forEach((r, k) => {
      const y = p.y + ER_HEAD + 3 + k * ER_ROW + ER_ROW / 2
      if (r.key) out.push(`<text class="key small b" x="${f1(p.x + ER_PAD)}" y="${f1(y)}" dominant-baseline="central">${r.key}</text>`)
      const typeW = r.type ? estimateTextWidth(r.type, 12) + 16 : 0
      const nameMax = p.w - 2 * ER_PAD - keyW - typeW
      out.push(
        `<text class="${r.more ? 't2' : 't'} small" x="${f1(p.x + ER_PAD + keyW)}" y="${f1(y)}" dominant-baseline="central">${escapeXml(fitText(r.name, nameMax, 13))}</text>`,
      )
      if (r.type) {
        out.push(
          `<text class="t2 small" x="${f1(p.x + p.w - ER_PAD)}" y="${f1(y)}" text-anchor="end" dominant-baseline="central">${escapeXml(fitText(r.type, p.w / 2, 12))}</text>`,
        )
      }
    })
    parts.push(out.join(''))
  }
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
