// 终端里的 Lucid：终端画不了 SVG。能显示图片的终端（iTerm2 3.5+、kitty、Ghostty，且 Claude Code
// 开着全屏渲染）画成 PNG 图片；其余终端（macOS 自带终端、Warp 等）给文字版，不再显示原始 JSON。
// 纯函数，无 I/O。

import type { ChartSpec } from './chart'
import { chartAlt, formatFull, parseChartSpec, renderChartSvg } from './chart'
import { compareAlt, compareMarkdown, parseCompareSpec, renderCompareSvg } from './compare'
import type { DiagramSpec } from './diagram'
import { diagramAlt, flatLabel, parseDiagramSpec, renderDiagramSvg } from './diagram'

export type TerminalEnv = {
  termProgram?: string
  termProgramVersion?: string
  term?: string
  kittyWindowId?: string
  isFullscreen?: boolean
}

// 类型文档：Image 在 kitty、Ghostty，以及 iTerm2 3.5 及以上的全屏渲染下才显示图片，其他情况只显示 alt。
export function supportsImages(env: TerminalEnv): boolean {
  if (env.isFullscreen !== true) return false
  const program = (env.termProgram ?? '').toLowerCase()
  if (program === 'iterm.app') return versionAtLeast(env.termProgramVersion, [3, 5])
  if (program === 'ghostty') return true
  return env.term === 'xterm-kitty' || (env.kittyWindowId ?? '') !== ''
}

function versionAtLeast(version: string | undefined, min: number[]): boolean {
  const parts = (version ?? '').split('.').map(n => Number.parseInt(n, 10))
  for (let i = 0; i < min.length; i++) {
    const v = parts[i]
    if (v === undefined || Number.isNaN(v)) return false
    if (v !== min[i]) return v > (min[i] ?? 0)
  }
  return true
}

// 终端一格大约高是宽的两倍：图片按原比例换算成格数，宽度留出两侧的边。
export function imageCells(svgWidth: number, svgHeight: number, columns: number | undefined) {
  const cols = Math.max(20, Math.min(110, (columns ?? 100) - 4))
  const rows = Math.max(4, Math.min(255, Math.round((cols * svgHeight) / svgWidth / 2)))
  return { columns: cols, rows }
}

// 缓存文件名：同一张图（同样的 SVG）只生成一次 PNG。FNV-1a，两个种子各 32 位。
export function cacheKey(text: string): string {
  const fnv = (seed: number) => {
    let h = seed >>> 0
    for (let i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i)
      h = Math.imul(h, 0x01000193) >>> 0
    }
    return h.toString(16).padStart(8, '0')
  }
  return fnv(0x811c9dc5) + fnv(0x1b873593)
}

// ---------- 文字版 ----------

const fmt = (v: number | null | undefined) => (v === null || v === undefined ? '—' : formatFull(v))

export function chartText(spec: ChartSpec): string {
  const head = [spec.title ? `**${spec.title}**` : undefined, [spec.subtitle, spec.yLabel ? `单位：${spec.yLabel}` : undefined].filter(Boolean).join('；') || undefined]
  const lines = spec.series.map(s => {
    const pts = s.data.flatMap((v, i) => (v === null ? [] : [[spec.x[i] ?? '', v] as const]))
    const mark = spec.highlight?.includes(s.name) ? '**' : ''
    if (pts.length === 0) return `- ${s.name}：无数据`
    // 点少就全列出来；点多时只给首尾和最高、最低，一行看得完。
    if (pts.length <= 8) return `- ${mark}${s.name}${mark}：${pts.map(([k, v]) => `${k} ${fmt(v)}`).join(' · ')}`
    const first = pts[0]
    const last = pts[pts.length - 1]
    const hi = pts.reduce((a, b) => (b[1] > a[1] ? b : a))
    const lo = pts.reduce((a, b) => (b[1] < a[1] ? b : a))
    if (!first || !last) return `- ${s.name}：无数据`
    return `- ${mark}${s.name}${mark}：${first[0]} ${fmt(first[1])} → ${last[0]} ${fmt(last[1])}（最高 ${hi[0]} ${fmt(hi[1])}，最低 ${lo[0]} ${fmt(lo[1])}）`
  })
  const notes = (spec.annotations ?? []).map(a => `- 标注 ${a.x}：${a.text}`)
  return [...head, ...lines, ...notes].filter(Boolean).join('\n')
}

export function diagramText(spec: DiagramSpec): string {
  if (spec.type === 'sequence') {
    let n = 0
    const lines = spec.steps.map(s => {
      if (s.kind === 'note') return `   备注（${s.over.join('、')}）：${s.text}`
      n++
      const text = `${n}. ${s.from} ${s.reply ? '⇢' : '→'} ${s.to}：${s.text}`
      return s.highlight ? `**${text}**` : text
    })
    return [spec.title ? `**${spec.title}**` : undefined, ...lines].filter(Boolean).join('\n')
  }
  if (spec.type === 'er') {
    const label = new Map(spec.entities.map(e => [e.id, e.label]))
    const name = (id: string) => label.get(id) ?? id
    const keyText = (k?: string) => (k ? `${k.toUpperCase().replace(',', ' ')} ` : '')
    const entities = spec.entities.map(
      e => `- ${spec.highlight.includes(e.id) ? `**${e.label}**` : e.label}${e.fields.length > 0 ? `：${e.fields.map(f => `${keyText(f.key)}${f.name}${f.type ? ` ${f.type}` : ''}`).join('，')}` : ''}`,
    )
    const relations = spec.relations.map(r => `- ${name(r.from)} ${r.fromCard}—${r.toCard} ${name(r.to)}${r.label ? `（${r.label}）` : ''}`)
    return [spec.title ? `**${spec.title}**` : undefined, '实体：', ...entities, relations.length > 0 ? '关系：' : undefined, ...relations]
      .filter(Boolean)
      .join('\n')
  }
  const label = new Map(spec.nodes.map(n => [n.id, flatLabel(n.label)]))
  const name = (id: string) => label.get(id) ?? id
  // 嵌套的分组按层缩进，子分组写在父分组下面。
  const groupLine = (g: (typeof spec.groups)[number], depth: number): string[] => {
    const members = spec.nodes.filter(n => n.group === g.id).map(n => flatLabel(n.label))
    const children = spec.groups.filter(c => c.parent === g.id)
    return [
      `${'  '.repeat(depth)}- ${g.label}${members.length > 0 ? `：${members.join('、')}` : ''}`,
      ...children.flatMap(c => groupLine(c, depth + 1)),
    ]
  }
  const groups = spec.groups.filter(g => g.parent === undefined).flatMap(g => groupLine(g, 0))
  const edges = spec.edges.map(e => `- ${name(e.from)} → ${name(e.to)}${e.label ? `（${e.label}）` : ''}${e.dashed ? '（虚线）' : ''}`)
  const body = edges.length > 0 ? edges : spec.nodes.map(n => `- ${flatLabel(n.label)}`)
  return [
    spec.title ? `**${spec.title}**` : undefined,
    groups.length > 0 ? '分组：' : undefined,
    ...groups,
    spec.highlight.length > 0 ? `重点：${spec.highlight.map(name).join('、')}` : undefined,
    ...body,
  ]
    .filter(Boolean)
    .join('\n')
}

// ---------- 一个图类代码块在终端里的内容 ----------

export type TerminalFigure = { svg: string; text: string; alt: string } | { error: string }

export const TERMINAL_CHART_WIDTH = 720

// 解析并同时给出图（SVG）和文字版；写错时给出原因，由调用方显示原始代码块。
export function terminalFigure(lang: string, body: string): TerminalFigure {
  try {
    if (lang === 'chart') {
      const r = parseChartSpec(body)
      if (!r.ok) return { error: r.error }
      return { svg: renderChartSvg(r.spec, { width: TERMINAL_CHART_WIDTH }), text: chartText(r.spec), alt: chartAlt(r.spec) }
    }
    if (lang === 'diagram') {
      const r = parseDiagramSpec(body)
      if (!r.ok) return { error: r.error }
      return { svg: renderDiagramSvg(r.spec), text: diagramText(r.spec), alt: diagramAlt(r.spec) }
    }
    if (lang === 'compare') {
      const r = parseCompareSpec(body)
      if (!r.ok) return { error: r.error }
      return { svg: renderCompareSvg(r.spec), text: compareMarkdown(r.spec), alt: compareAlt(r.spec) }
    }
  } catch (err) {
    return { error: (err as Error).message }
  }
  return { error: `不是图类代码块：${lang}` }
}
