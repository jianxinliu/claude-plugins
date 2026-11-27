// 把模型写的 ```chart 代码块（JSON）转成 SVG 字符串。纯函数，不依赖 DOM / Node。
// 设计依据见 docs/research-内容呈现与理解.md：标题写结论（R15）、在图上直接标注（R8）、
// 只高亮与问题相关的系列（R3），对应的规则号写在各段旁边。

import { escapeXml, estimateTextWidth, f1, FONT, truncate } from './svg'

export type ChartType = 'line' | 'bar'

export type ChartSeries = {
  name: string
  data: readonly (number | null)[]
}

export type ChartAnnotation = {
  x: string
  text: string
  series?: string
}

export type ChartSpec = {
  type: ChartType
  title?: string
  subtitle?: string
  yLabel?: string
  x: readonly string[]
  series: readonly ChartSeries[]
  highlight?: readonly string[]
  annotations?: readonly ChartAnnotation[]
}

export const MAX_SERIES = 8
export const MAX_POINTS = 1000
export const MAX_ANNOTATIONS = 6
// Svg 元素的 source 上限是 131072 个字符，留出余量给样式和标签。
const MAX_SVG_CHARS = 120_000

export type ParseResult = { ok: true; spec: ChartSpec } | { ok: false; error: string }

export function parseChartSpec(source: string): ParseResult {
  let value: unknown
  try {
    value = JSON.parse(source)
  } catch (err) {
    return { ok: false, error: `JSON 解析失败：${(err as Error).message}` }
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { ok: false, error: '顶层应是对象 {type, x, series}' }
  }
  const v = value as Record<string, unknown>
  if (v.type !== 'line' && v.type !== 'bar') {
    return { ok: false, error: `type 应为 "line" 或 "bar"，实际是 ${JSON.stringify(v.type)}` }
  }
  if (!Array.isArray(v.x) || v.x.length === 0) {
    return { ok: false, error: 'x 应是非空数组' }
  }
  if (v.x.length > MAX_POINTS) {
    return { ok: false, error: `x 有 ${v.x.length} 个点，超过上限 ${MAX_POINTS}` }
  }
  if (!Array.isArray(v.series) || v.series.length === 0) {
    return { ok: false, error: 'series 应是非空数组' }
  }
  if (v.series.length > MAX_SERIES) {
    return { ok: false, error: `series 有 ${v.series.length} 条，超过上限 ${MAX_SERIES}` }
  }
  const x = v.x.map(label => String(label))
  const series: ChartSeries[] = []
  for (const [i, s] of v.series.entries()) {
    const item = s as Record<string, unknown> | null
    if (typeof item !== 'object' || item === null || !Array.isArray(item.data)) {
      return { ok: false, error: `series[${i}] 应是 {name, data:[...]}` }
    }
    if (item.data.length !== x.length) {
      return {
        ok: false,
        error: `series[${i}].data 有 ${item.data.length} 个值，x 有 ${x.length} 个，长度应一致`,
      }
    }
    const bad = item.data.findIndex(d => d !== null && (typeof d !== 'number' || !Number.isFinite(d)))
    if (bad >= 0) {
      return { ok: false, error: `series[${i}].data[${bad}] 不是数字：${JSON.stringify(item.data[bad])}` }
    }
    series.push({
      name: typeof item.name === 'string' && item.name !== '' ? item.name : `系列 ${i + 1}`,
      data: item.data as (number | null)[],
    })
  }
  if (series.every(s => s.data.every(d => d === null))) {
    return { ok: false, error: 'series 里没有任何数值' }
  }
  const names = new Set(series.map(s => s.name))

  let highlight: string[] | undefined
  if (v.highlight !== undefined) {
    if (!Array.isArray(v.highlight) || v.highlight.some(h => typeof h !== 'string')) {
      return { ok: false, error: 'highlight 应是系列名组成的数组' }
    }
    const unknown = v.highlight.find(h => !names.has(h))
    if (unknown !== undefined) return { ok: false, error: `highlight 里的 "${unknown}" 不是任何系列的 name` }
    highlight = v.highlight
  }

  let annotations: ChartAnnotation[] | undefined
  if (v.annotations !== undefined) {
    if (!Array.isArray(v.annotations)) return { ok: false, error: 'annotations 应是数组' }
    if (v.annotations.length > MAX_ANNOTATIONS) {
      return { ok: false, error: `annotations 有 ${v.annotations.length} 条，超过上限 ${MAX_ANNOTATIONS}` }
    }
    annotations = []
    for (const [i, a] of v.annotations.entries()) {
      const item = a as Record<string, unknown> | null
      if (typeof item !== 'object' || item === null || typeof item.text !== 'string') {
        return { ok: false, error: `annotations[${i}] 应是 {x, text, series?}` }
      }
      const ax = String(item.x)
      if (!x.includes(ax)) return { ok: false, error: `annotations[${i}].x "${ax}" 不在 x 里` }
      if (item.series !== undefined && (typeof item.series !== 'string' || !names.has(item.series))) {
        return { ok: false, error: `annotations[${i}].series ${JSON.stringify(item.series)} 不是任何系列的 name` }
      }
      annotations.push({ x: ax, text: item.text, series: item.series as string | undefined })
    }
  }

  return {
    ok: true,
    spec: {
      type: v.type,
      title: typeof v.title === 'string' ? v.title : undefined,
      subtitle: typeof v.subtitle === 'string' ? v.subtitle : undefined,
      yLabel: typeof v.yLabel === 'string' ? v.yLabel : undefined,
      x,
      series,
      highlight,
      annotations,
    },
  }
}

// 配色取自 dataviz 参考调色板：分类色按固定顺序分配，明暗两套各自取值。
const LIGHT = {
  surface: '#fcfcfb',
  ink: '#0b0b0b',
  ink2: '#52514e',
  muted: '#898781',
  grid: '#e1e0d9',
  axis: '#c3c2b7',
  dimmed: '#c3c2b7',
  series: ['#2a78d6', '#eb6834', '#1baf7a', '#eda100', '#e87ba4', '#008300', '#6250d6', '#e34948'],
}
const DARK = {
  surface: '#1a1a19',
  ink: '#f0efec',
  ink2: '#c3c2b7',
  muted: '#898781',
  grid: '#2c2c2a',
  axis: '#383835',
  dimmed: '#52514e',
  series: ['#3987e5', '#d95926', '#199e70', '#c98500', '#d55181', '#0ca30c', '#9085e9', '#e66767'],
}

function themeCss(t: typeof LIGHT): string {
  const seriesRules = t.series
    .map((c, i) => `.s${i}{stroke:${c};fill:${c}}.l${i}{stroke:${c};fill:none}`)
    .join('')
  return (
    `.t{fill:${t.ink}}.t2{fill:${t.ink2}}.m{fill:${t.muted}}` +
    `.tipbox{fill:${t.surface};stroke:${t.axis}}.guide{stroke:${t.axis}}.shade{fill:${t.ink};fill-opacity:.05}` +
    `.ann{stroke:${t.ink2};fill:none}` +
    // 非高亮系列统一退成中性灰；放在系列色之后才能覆盖。
    `.g{stroke:${t.grid}}.a{stroke:${t.axis}}${seriesRules}` +
    `.mute{stroke:${t.dimmed};fill:${t.dimmed}}.lmute{stroke:${t.dimmed};fill:none}` +
    // .ring 最后：数据点描边取背景色，形成与折线分开的 2px 圈。
    `.ring{stroke:${t.surface}}`
  )
}

const TITLE_FONT = 17
const SMALL_FONT = 13

const STYLE =
  `<style>text{font-family:system-ui,-apple-system,"PingFang SC",sans-serif;font-size:${FONT}px}` +
  `.title{font-size:${TITLE_FONT}px;font-weight:600}.b{font-weight:600}.small{font-size:${SMALL_FONT}px}` +
  // 悬停层用 CSS :hover 显隐，不依赖原生 <title> 提示：桌面端的沙箱框里原生提示不出现。
  `.hit{fill:#000;fill-opacity:0;stroke:none;pointer-events:all}.tip,.guide,.shade{visibility:hidden;pointer-events:none}` +
  `.col:hover .tip,.col:hover .guide,.col:hover .shade{visibility:visible}${themeCss(LIGHT)}` +
  `@media (prefers-color-scheme:dark){${themeCss(DARK)}}</style>`


export function formatNumber(n: number): string {
  const abs = Math.abs(n)
  const units: [number, string][] = [
    [1e12, 'T'],
    [1e9, 'B'],
    [1e6, 'M'],
    [1e3, 'k'],
  ]
  for (const [size, suffix] of units) {
    if (abs >= size) return `${trimZeros((n / size).toFixed(1))}${suffix}`
  }
  if (abs !== 0 && abs < 0.01) return n.toExponential(1)
  return trimZeros(n.toFixed(abs < 1 ? 2 : abs < 100 ? 1 : 0))
}

function trimZeros(s: string): string {
  return s.includes('.') ? s.replace(/\.?0+$/, '') : s
}

// 提示框里给完整数值：整数加千分位，小数最多保留 4 位。
export function formatFull(n: number): string {
  const [int = '0', frac] = trimZeros(n.toFixed(4)).split('.')
  const sign = int.startsWith('-') ? '-' : ''
  const digits = sign ? int.slice(1) : int
  const grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return `${sign}${grouped}${frac ? `.${frac}` : ''}`
}

export function niceTicks(min: number, max: number, count = 5): number[] {
  if (min === max) {
    const pad = min === 0 ? 1 : Math.abs(min) * 0.1
    min -= pad
    max += pad
  }
  const raw = (max - min) / count
  const mag = 10 ** Math.floor(Math.log10(raw))
  const step = [1, 2, 2.5, 5, 10].map(f => f * mag).find(s => s >= raw) ?? 10 * mag
  const lo = Math.floor(min / step) * step
  const hi = Math.ceil(max / step) * step
  const ticks: number[] = []
  // 用整数步数累加，避免 0.1 + 0.2 这类浮点误差在刻度上露出来。
  for (let i = 0; lo + i * step <= hi + step / 1e6; i++) {
    ticks.push(Number((lo + i * step).toPrecision(12)))
  }
  return ticks
}

export const DEFAULT_WIDTH = 640
const MIN_WIDTH = 480
const MAX_WIDTH = 2400

export type RenderOptions = {
  // 画布宽度（CSS 像素）。按客户端版面宽度给，字号就保持原大，宽的版面多出来的是绘图区。
  width?: number
  // 绘图区高度与宽度之比；放大时给得更高。
  heightRatio?: number
}
const PAD_LEFT = 60
const PAD_RIGHT = 16
const BAR_RADIUS = 4
const ANNOTATION_ROW = 19
// 线尾直接写系列名（R8）：系列多了标签会挤在一起，超过这个数只留图例。
const MAX_DIRECT_LABELS = 4

type Layout = {
  band: number
  xCenter: (i: number) => number
  yOf: (v: number) => number
  plotTop: number
  plotBottom: number
  plotLeft: number
  plotRight: number
}

export function renderChartSvg(spec: ChartSpec, options: RenderOptions = {}): string {
  const WIDTH = Math.round(Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, options.width ?? DEFAULT_WIDTH)))
  // 绘图区不低于 260：窄版面上也要看得清起伏；也不高于 720，免得一屏装不下。
  const PLOT_HEIGHT = Math.round(Math.min(720, Math.max(260, WIDTH * (options.heightRatio ?? 0.42))))
  const values = spec.series.flatMap(s => s.data.filter((d): d is number => d !== null))
  let lo = Math.min(...values)
  let hi = Math.max(...values)
  // 柱状图的柱子必须从 0 起，否则长度不再代表数值。
  if (spec.type === 'bar') {
    lo = Math.min(0, lo)
    hi = Math.max(0, hi)
  }
  const ticks = niceTicks(lo, hi)
  const yMin = ticks[0] ?? lo
  const yMax = ticks[ticks.length - 1] ?? hi

  const cls = seriesClasses(spec)
  const directLabels =
    spec.type === 'line' && spec.series.length <= MAX_DIRECT_LABELS && spec.x.length >= 2
  const directLabelWidth = directLabels
    ? Math.min(120, Math.max(...spec.series.map(s => estimateTextWidth(truncate(s.name, 10)))) + 18)
    : 0

  const parts: string[] = []
  let top = 12
  if (spec.title) {
    parts.push(`<text class="t title" x="${PAD_LEFT}" y="${top + 17}">${escapeXml(spec.title)}</text>`)
    top += 28
  }
  if (spec.subtitle) {
    parts.push(`<text class="t2" x="${PAD_LEFT}" y="${top + 14}">${escapeXml(spec.subtitle)}</text>`)
    top += 24
  }
  if (spec.series.length >= 2) {
    let lx = PAD_LEFT
    spec.series.forEach((s, i) => {
      parts.push(
        `<rect class="${cls.fill[i]}" x="${lx}" y="${top + 6}" width="12" height="12" rx="2" stroke="none"/>` +
          `<text class="t2" x="${lx + 17}" y="${top + 16}">${escapeXml(s.name)}</text>`,
      )
      lx += 17 + estimateTextWidth(s.name) + 20
    })
    top += 28
  }
  if (spec.yLabel) {
    parts.push(`<text class="m" x="${PAD_LEFT}" y="${top + 12}">${escapeXml(spec.yLabel)}</text>`)
    top += 20
  }

  const plotLeft = PAD_LEFT
  const plotRight = WIDTH - PAD_RIGHT - directLabelWidth
  const plotWidth = plotRight - plotLeft
  const n = spec.x.length
  const band = plotWidth / n
  // 线图的点落在等分格的中心；柱图同理，柱组居中于格内。
  const xCenter = (i: number) => plotLeft + band * (i + 0.5)

  const placed = placeAnnotations(spec, xCenter, plotLeft, plotRight)
  const annotationRows = placed.reduce((m, a) => Math.max(m, a.row + 1), 0)
  const annotationTop = top + 4
  top += 6 + annotationRows * ANNOTATION_ROW

  const plotTop = top
  const plotBottom = plotTop + PLOT_HEIGHT
  const height = plotBottom + 34
  const yOf = (v: number) => plotBottom - ((v - yMin) / (yMax - yMin)) * PLOT_HEIGHT
  const layout: Layout = { band, xCenter, yOf, plotTop, plotBottom, plotLeft, plotRight }

  for (const t of ticks) {
    const y = yOf(t).toFixed(1)
    parts.push(
      `<line class="g" x1="${plotLeft}" x2="${plotRight}" y1="${y}" y2="${y}" stroke-width="1"/>` +
        `<text class="m" x="${plotLeft - 8}" y="${y}" text-anchor="end" dominant-baseline="middle">${formatNumber(t)}</text>`,
    )
  }
  const baseline = yOf(yMin <= 0 && yMax >= 0 ? 0 : yMin).toFixed(1)
  parts.push(`<line class="a" x1="${plotLeft}" x2="${plotRight}" y1="${baseline}" y2="${baseline}" stroke-width="1"/>`)

  const labelEvery = Math.max(1, Math.ceil(n / Math.max(1, Math.floor(plotWidth / 80))))
  spec.x.forEach((label, i) => {
    if (i % labelEvery !== 0) return
    parts.push(
      `<text class="m" x="${f1(xCenter(i))}" y="${plotBottom + 22}" text-anchor="middle">${escapeXml(truncate(label, 12))}</text>`,
    )
  })

  // 标注线画在数据下面，不遮挡线和柱子；文字在绘图区上方单独的行里。
  for (const a of placed) {
    const y = annotationTop + a.row * ANNOTATION_ROW
    parts.push(
      `<line class="ann" x1="${f1(a.cx)}" x2="${f1(a.cx)}" y1="${y + 4}" y2="${plotBottom}" stroke-width="1" stroke-dasharray="3 3"/>` +
        `<text class="t2 small" x="${f1(a.textX)}" y="${y + 13}" text-anchor="${a.anchor}">${escapeXml(a.text)}</text>`,
    )
  }

  if (spec.type === 'line') {
    parts.push(...renderLines(spec, cls, layout))
    if (directLabels) parts.push(...renderDirectLabels(spec, cls, layout))
  } else {
    parts.push(...renderBars(spec, cls, layout))
  }
  parts.push(...renderAnnotationMarks(spec, layout))
  parts.push(...renderHoverColumns(spec, cls, layout))

  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${WIDTH} ${height}" width="${WIDTH}" height="${height}">` +
    STYLE +
    // 底色默认透明，图落在回复的背景上；导出成文件时由 export.ts 补上浅色底。
    `<rect class="bg" x="0" y="0" width="${WIDTH}" height="${height}" fill="none"/>` +
    parts.join('') +
    `</svg>`
  if (svg.length > MAX_SVG_CHARS) {
    throw new Error(`生成的 SVG 有 ${svg.length} 个字符，超过上限 ${MAX_SVG_CHARS}，请减少数据点`)
  }
  return svg
}

type SeriesClasses = { fill: string[]; line: string[] }

// 给了 highlight 时，只有被点名的系列保留颜色，其余退成灰色（R3：强调要少而准）。
function seriesClasses(spec: ChartSpec): SeriesClasses {
  const keep = spec.highlight && spec.highlight.length > 0 ? new Set(spec.highlight) : undefined
  const fill = spec.series.map((s, i) => (keep && !keep.has(s.name) ? 'mute' : `s${i}`))
  const line = spec.series.map((s, i) => (keep && !keep.has(s.name) ? 'lmute' : `l${i}`))
  return { fill, line }
}

function renderLines(spec: ChartSpec, cls: SeriesClasses, l: Layout): string[] {
  const parts: string[] = []
  const showMarkers = spec.x.length <= 40
  // 灰色系列先画，高亮系列压在上面。
  const order = spec.series.map((_, i) => i).sort((a, b) => Number(cls.line[b] === 'lmute') - Number(cls.line[a] === 'lmute'))
  for (const si of order) {
    const s = spec.series[si]
    if (!s) continue
    // null 处断开折线，不把缺失值当 0 画。
    let d = ''
    let penDown = false
    s.data.forEach((v, i) => {
      if (v === null) {
        penDown = false
        return
      }
      d += `${penDown ? 'L' : 'M'}${f1(l.xCenter(i))} ${f1(l.yOf(v))}`
      penDown = true
    })
    parts.push(`<path class="${cls.line[si]}" d="${d}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`)
  }
  if (!showMarkers) return parts
  for (const si of order) {
    spec.series[si]?.data.forEach((v, i) => {
      if (v === null) return
      parts.push(
        `<circle class="${cls.fill[si]} ring dot" cx="${f1(l.xCenter(i))}" cy="${f1(l.yOf(v))}" r="4" stroke-width="2"/>`,
      )
    })
  }
  return parts
}

// 在每条线最后一个有值的点右侧写系列名，标签之间至少隔 14px，避免重叠。
function renderDirectLabels(spec: ChartSpec, cls: SeriesClasses, l: Layout): string[] {
  const labels = spec.series
    .map((s, si) => {
      const last = s.data.reduce<number>((found, v, i) => (v === null ? found : i), -1)
      const v = s.data[last]
      return v === null || v === undefined ? undefined : { si, name: s.name, y: l.yOf(v) }
    })
    .filter((x): x is { si: number; name: string; y: number } => x !== undefined)
    .sort((a, b) => a.y - b.y)
  for (let i = 1; i < labels.length; i++) {
    const prev = labels[i - 1]
    const cur = labels[i]
    if (prev && cur && cur.y - prev.y < 14) cur.y = prev.y + 14
  }
  const x = l.plotRight + 8
  return labels.map(
    lab =>
      `<rect class="${cls.fill[lab.si]}" stroke="none" x="${x}" y="${f1(lab.y - 1)}" width="8" height="2"/>` +
      `<text class="t2" x="${x + 12}" y="${f1(lab.y)}" dominant-baseline="middle">${escapeXml(truncate(lab.name, 10))}</text>`,
  )
}

function renderBars(spec: ChartSpec, cls: SeriesClasses, l: Layout): string[] {
  const parts: string[] = []
  const k = spec.series.length
  const gap = 2
  const groupWidth = l.band * 0.72
  const barWidth = Math.max(1, (groupWidth - gap * (k - 1)) / k)
  const zero = l.yOf(0)
  spec.x.forEach((_, i) => {
    const left = l.xCenter(i) - groupWidth / 2
    spec.series.forEach((s, si) => {
      const v = s.data[i]
      if (v === null || v === undefined) return
      const x = left + si * (barWidth + gap)
      parts.push(`<path class="${cls.fill[si]} bar" stroke="none" d="${barPath(x, barWidth, zero, l.yOf(v))}"/>`)
    })
  })
  return parts
}

type PlacedAnnotation = {
  text: string
  cx: number
  textX: number
  anchor: 'start' | 'end'
  row: number
}

// 标注文字按顺序放进第一行放得下的位置；靠右的翻到竖线左侧，避免超出绘图区。
function placeAnnotations(
  spec: ChartSpec,
  xCenter: (i: number) => number,
  plotLeft: number,
  plotRight: number,
): PlacedAnnotation[] {
  const rowsEnd: { from: number; to: number }[][] = []
  return (spec.annotations ?? []).map(a => {
    const cx = xCenter(spec.x.indexOf(a.x))
    const text = truncate(a.text, 24)
    const w = estimateTextWidth(text, SMALL_FONT)
    const flip = cx + 4 + w > plotRight
    const from = flip ? Math.max(plotLeft, cx - 4 - w) : cx + 4
    const to = from + w
    let row = rowsEnd.findIndex(spans => spans.every(s => to + 6 < s.from || from > s.to + 6))
    if (row < 0) {
      rowsEnd.push([])
      row = rowsEnd.length - 1
    }
    rowsEnd[row]?.push({ from, to })
    return { text, cx, textX: flip ? cx - 4 : cx + 4, anchor: flip ? 'end' : 'start', row }
  })
}

// 标注点名了系列时，在那个数据点上加一个圈；柱图圈在柱顶。
function renderAnnotationMarks(spec: ChartSpec, l: Layout): string[] {
  const parts: string[] = []
  const k = spec.series.length
  const groupWidth = l.band * 0.72
  const barWidth = Math.max(1, (groupWidth - 2 * (k - 1)) / k)
  for (const a of spec.annotations ?? []) {
    if (a.series === undefined) continue
    const i = spec.x.indexOf(a.x)
    const si = spec.series.findIndex(s => s.name === a.series)
    const v = spec.series[si]?.data[i]
    if (v === null || v === undefined) continue
    const cx = spec.type === 'line' ? l.xCenter(i) : l.xCenter(i) - groupWidth / 2 + si * (barWidth + 2) + barWidth / 2
    parts.push(`<circle class="ann" cx="${f1(cx)}" cy="${f1(l.yOf(v))}" r="7" stroke-width="2"/>`)
  }
  return parts
}

// 每个 x 一列：整列高的透明命中区，悬停时显示参考线和列出所有系列数值的提示框。
// 各列画在数据之后，提示框就压在线和柱子上面。
function renderHoverColumns(spec: ChartSpec, cls: SeriesClasses, l: Layout): string[] {
  const parts: string[] = []
  const lineHeight = 20
  const pad = 8
  spec.x.forEach((label, i) => {
    const cx = l.xCenter(i)
    const left = cx - l.band / 2
    const rows = spec.series.map((s, si) => {
      const v = s.data[i]
      return { si, name: s.name, value: v === null || v === undefined ? '—' : formatFull(v) }
    })
    const textWidth = Math.max(
      estimateTextWidth(label),
      ...rows.map(r => 14 + estimateTextWidth(r.name) + 12 + estimateTextWidth(r.value)),
    )
    const boxWidth = textWidth + pad * 2
    const boxHeight = pad * 2 + lineHeight * (rows.length + 1) - 4
    // 靠右的列把提示框放到参考线左边，避免超出画布。
    const boxX = cx + 10 + boxWidth > l.plotRight ? cx - 10 - boxWidth : cx + 10
    const boxY = l.plotTop + 4
    const valueX = boxX + boxWidth - pad
    const lines = rows
      .map((r, row) => {
        const y = boxY + pad + lineHeight * (row + 1) + 10
        return (
          `<rect class="${cls.fill[r.si]}" stroke="none" x="${f1(boxX + pad)}" y="${f1(y - 9)}" width="10" height="10" rx="2"/>` +
          `<text class="t2" x="${f1(boxX + pad + 14)}" y="${f1(y)}">${escapeXml(r.name)}</text>` +
          `<text class="t" x="${f1(valueX)}" y="${f1(y)}" text-anchor="end">${escapeXml(r.value)}</text>`
        )
      })
      .join('')
    parts.push(
      `<g class="col">` +
        `<rect class="shade" x="${f1(left)}" y="${l.plotTop}" width="${f1(l.band)}" height="${l.plotBottom - l.plotTop}"/>` +
        `<line class="guide" x1="${f1(cx)}" x2="${f1(cx)}" y1="${l.plotTop}" y2="${l.plotBottom}" stroke-width="1"/>` +
        `<rect class="hit" x="${f1(left)}" y="${l.plotTop}" width="${f1(l.band)}" height="${l.plotBottom - l.plotTop}"/>` +
        `<g class="tip">` +
        `<rect class="tipbox" x="${f1(boxX)}" y="${boxY}" width="${f1(boxWidth)}" height="${boxHeight}" rx="6" stroke-width="1"/>` +
        `<text class="t b" x="${f1(boxX + pad)}" y="${boxY + pad + 10}">${escapeXml(label)}</text>` +
        lines +
        `</g></g>`,
    )
  })
  return parts
}

// 只把远离基线的那一端做成圆角，柱子贴着基线的一端保持直角。
function barPath(x: number, w: number, base: number, end: number): string {
  const h = Math.abs(end - base)
  const r = Math.min(BAR_RADIUS, w / 2, h)
  if (h === 0) return `M${f1(x)} ${f1(base)}h${f1(w)}`
  const dir = end < base ? 1 : -1 // 1：向上长（正值）
  return (
    `M${f1(x)} ${f1(base)}` +
    `V${f1(end + dir * r)}` +
    `Q${f1(x)} ${f1(end)} ${f1(x + r)} ${f1(end)}` +
    `H${f1(x + w - r)}` +
    `Q${f1(x + w)} ${f1(end)} ${f1(x + w)} ${f1(end + dir * r)}` +
    `V${f1(base)}Z`
  )
}




export function chartAlt(spec: ChartSpec): string {
  const kind = spec.type === 'line' ? '折线图' : '柱状图'
  const names = spec.series.map(s => s.name).join('、')
  return `${kind}${spec.title ? `「${spec.title}」` : ''}：${names}，共 ${spec.x.length} 个点（${spec.x[0]} 至 ${spec.x[spec.x.length - 1]}）`
}
