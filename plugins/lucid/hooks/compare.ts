// 把 ```compare 代码块（JSON）画成对比表：多个方案按同一组指标逐行比较。
// 依据：查值和逐项比较是符号型任务，表格最合适（docs 里的 R9，认知契合）；
// 单元格内的小条形用长度编码，比只看数字更快比出大小（Cleveland & McGill）；
// 推荐列和每行最优值用强调色标出，其余保持中性（R3：强调要少而准）。

import { escapeXml, estimateTextWidth, f1, fitText, FONT, wrapText } from './svg'

export type CompareValue = number | string | null

export type CompareRow = {
  label: string
  values: CompareValue[]
  unit?: string
  better?: 'higher' | 'lower'
}

export type CompareSpec = {
  title?: string
  columns: string[]
  rows: CompareRow[]
  recommend?: number
}

export const MAX_COLUMNS = 6
export const MAX_ROWS = 20

export type CompareParse = { ok: true; spec: CompareSpec } | { ok: false; error: string }

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)

export function parseCompareSpec(source: string): CompareParse {
  let v: unknown
  try {
    v = JSON.parse(source)
  } catch (err) {
    return { ok: false, error: `JSON 解析失败：${(err as Error).message}` }
  }
  if (!isObj(v)) return { ok: false, error: '顶层应是对象 {columns, rows}' }
  if (!Array.isArray(v.columns) || v.columns.length < 2) return { ok: false, error: 'columns 应是至少 2 个方案名的数组' }
  if (v.columns.length > MAX_COLUMNS) return { ok: false, error: `columns 有 ${v.columns.length} 个，超过上限 ${MAX_COLUMNS}` }
  const columns = v.columns.map(String)
  if (!Array.isArray(v.rows) || v.rows.length === 0) return { ok: false, error: 'rows 应是非空数组' }
  if (v.rows.length > MAX_ROWS) return { ok: false, error: `rows 有 ${v.rows.length} 行，超过上限 ${MAX_ROWS}` }
  const rows: CompareRow[] = []
  for (const [i, r] of v.rows.entries()) {
    if (!isObj(r) || typeof r.label !== 'string' || !Array.isArray(r.values)) {
      return { ok: false, error: `rows[${i}] 应是 {label, values:[...]}` }
    }
    if (r.values.length !== columns.length) {
      return { ok: false, error: `rows[${i}].values 有 ${r.values.length} 个值，columns 有 ${columns.length} 个，长度应一致` }
    }
    const bad = r.values.findIndex(x => x !== null && typeof x !== 'string' && !(typeof x === 'number' && Number.isFinite(x)))
    if (bad >= 0) return { ok: false, error: `rows[${i}].values[${bad}] 应是数字、文字或 null` }
    if (r.better !== undefined && r.better !== 'higher' && r.better !== 'lower') {
      return { ok: false, error: `rows[${i}].better 应为 "higher" 或 "lower"，实际是 ${JSON.stringify(r.better)}` }
    }
    rows.push({
      label: r.label,
      values: r.values as CompareValue[],
      unit: typeof r.unit === 'string' && r.unit !== '' ? r.unit : undefined,
      better: r.better as CompareRow['better'],
    })
  }
  let recommend: number | undefined
  if (v.recommend !== undefined) {
    recommend = typeof v.recommend === 'number' ? v.recommend : columns.indexOf(String(v.recommend))
    if (!Number.isInteger(recommend) || recommend < 0 || recommend >= columns.length) {
      return { ok: false, error: `recommend ${JSON.stringify(v.recommend)} 应是方案名或从 0 开始的列号` }
    }
  }
  return { ok: true, spec: { title: typeof v.title === 'string' ? v.title : undefined, columns, rows, recommend } }
}

// 一行里哪些列是最优值；没写 better、或这一行不全是数字时不判断。
export function bestColumns(row: CompareRow): Set<number> {
  if (row.better === undefined) return new Set()
  const nums = row.values.map(v => (typeof v === 'number' ? v : undefined))
  const present = nums.filter((n): n is number => n !== undefined)
  if (present.length < 2) return new Set()
  const target = row.better === 'higher' ? Math.max(...present) : Math.min(...present)
  return new Set(nums.flatMap((n, i) => (n === target ? [i] : [])))
}

// 相对推荐方案的差值，用百分比写；推荐值为 0 或不是数字时不写。
export function deltaText(value: CompareValue, base: CompareValue): string | undefined {
  if (typeof value !== 'number' || typeof base !== 'number' || base === 0 || value === base) return undefined
  const pct = ((value - base) / Math.abs(base)) * 100
  const rounded = Math.abs(pct) >= 10 ? Math.round(pct) : Math.round(pct * 10) / 10
  return `${rounded > 0 ? '+' : ''}${rounded}%`
}

export function formatCell(value: CompareValue, unit?: string): string {
  if (value === null) return '—'
  if (typeof value === 'string') return value
  const s = Number.isInteger(value) ? value.toLocaleString('en-US') : String(Math.round(value * 1000) / 1000)
  return unit ? `${s} ${unit}` : s
}

// ---------- SVG ----------

const LIGHT = { ink: '#0b0b0b', ink2: '#52514e', muted: '#898781', line: '#e1e0d9', bar: '#c3c2b7', accent: '#eb6834', tint: '#fdeee7', rowHover: '#0b0b0b' }
const DARK = { ink: '#f0efec', ink2: '#c3c2b7', muted: '#898781', line: '#2c2c2a', bar: '#52514e', accent: '#d95926', tint: '#3a2219', rowHover: '#f0efec' }

function themeCss(t: typeof LIGHT): string {
  return (
    `.t{fill:${t.ink}}.t2{fill:${t.ink2}}.m{fill:${t.muted}}.ac{fill:${t.accent}}` +
    `.sep{stroke:${t.line}}.bar{fill:${t.bar}}.bar.best{fill:${t.accent}}.tint{fill:${t.tint}}` +
    `.rowbg{fill:${t.rowHover};fill-opacity:0}.row:hover .rowbg{fill-opacity:.04}`
  )
}

const STYLE =
  `<style>text{font-family:system-ui,-apple-system,"PingFang SC",sans-serif;font-size:${FONT}px}` +
  `.title{font-size:17px;font-weight:600}.b{font-weight:600}.small{font-size:12px}${themeCss(LIGHT)}` +
  `@media (prefers-color-scheme:dark){${themeCss(DARK)}}</style>`

const MARGIN = 20
const ROW_H = 46
const HEAD_H = 46
const BAR_H = 4
// 文字格按列宽折行：最多 4 行，行高 19，上下各留 13。
const MAX_CELL_LINES = 4
const CELL_LINE_H = 19
const CELL_PAD_Y = 13

// 这一行全是数字、且不全为 0 时才画条形。
function hasBarsRow(row: CompareRow): boolean {
  const nums = row.values.filter((v): v is number => typeof v === 'number')
  return nums.length === row.values.length && nums.some(v => v !== 0)
}

export function renderCompareSvg(spec: CompareSpec): string {
  const n = spec.columns.length
  const labelW = Math.min(200, Math.max(96, ...spec.rows.map(r => estimateTextWidth(r.label) + 24)))
  const rec = spec.recommend
  const cellTexts = spec.rows.map(r => r.values.map(v => formatCell(v, r.unit)))
  const colW = spec.columns.map((c, i) => {
    const head = estimateTextWidth(c, FONT) + (i === rec ? estimateTextWidth(' · 推荐', 12) : 0)
    const cells = cellTexts.map((row, ri) => {
      const d = rec === undefined || i === rec ? undefined : deltaText(spec.rows[ri]?.values[i] ?? null, spec.rows[ri]?.values[rec] ?? null)
      return estimateTextWidth(row[i] ?? '') + (d ? estimateTextWidth(` ${d}`, 12) + 6 : 0)
    })
    return Math.min(240, Math.max(120, head + 28, ...cells.map(w => w + 28)))
  })
  const colX: number[] = []
  let x = MARGIN + labelW
  for (const w of colW) {
    colX.push(x)
    x += w
  }
  const width = x + MARGIN

  // 每格折好的行，以及每行的高度：有条形的行只放一行（条形紧贴在文字下面，折行会压到字），
  // 放不下就截断；文字行按最多那格的行数加高。
  const cellLines = cellTexts.map((row, ri) => {
    const r = spec.rows[ri]
    const bars = r !== undefined && hasBarsRow(r)
    return row.map((text, i) => {
      const d = rec === undefined || i === rec || !r ? undefined : deltaText(r.values[i] ?? null, r.values[rec] ?? null)
      const room = (colW[i] ?? 120) - 28 - (d ? estimateTextWidth(` ${d}`, 12) + 6 : 0)
      return bars ? [fitText(text, room)] : wrapText(text, room, MAX_CELL_LINES)
    })
  })
  const rowH = cellLines.map(row => Math.max(ROW_H, 2 * CELL_PAD_Y + Math.max(1, ...row.map(l => l.length)) * CELL_LINE_H))
  const rowTop: number[] = []
  rowH.reduce((acc, h, i) => ((rowTop[i] = acc), acc + h), 0)
  const bodyH = rowH.reduce((a, b) => a + b, 0)
  let top = MARGIN
  const parts: string[] = []
  if (spec.title) {
    parts.push(`<text class="t title" x="${MARGIN}" y="${top + 16}">${escapeXml(spec.title)}</text>`)
    top += 34
  }
  const tableTop = top
  const height = tableTop + HEAD_H + bodyH + MARGIN

  // 推荐列整列铺浅色底，最先画，压在最下面。
  if (rec !== undefined) {
    parts.push(
      `<rect class="tint" x="${f1(colX[rec] ?? 0)}" y="${tableTop}" width="${f1(colW[rec] ?? 0)}" height="${HEAD_H + bodyH}" rx="8"/>`,
    )
  }

  // 表头
  spec.columns.forEach((c, i) => {
    const cx = (colX[i] ?? 0) + 14
    const isRec = i === rec
    parts.push(
      `<text class="${isRec ? 'ac' : 't'} b" x="${f1(cx)}" y="${tableTop + 28}">${escapeXml(fitText(c, (colW[i] ?? 120) - 28))}` +
        (isRec ? `<tspan class="ac small"> · 推荐</tspan>` : '') +
        `</text>`,
    )
  })
  parts.push(`<line class="sep" x1="${MARGIN}" x2="${f1(width - MARGIN)}" y1="${tableTop + HEAD_H}" y2="${tableTop + HEAD_H}" stroke-width="1.5"/>`)

  spec.rows.forEach((row, ri) => {
    const y0 = tableTop + HEAD_H + (rowTop[ri] ?? 0)
    const h = rowH[ri] ?? ROW_H
    const best = bestColumns(row)
    const nums = row.values.filter((v): v is number => typeof v === 'number')
    const maxAbs = Math.max(0, ...nums.map(Math.abs))
    const hasBars = hasBarsRow(row)
    // 有条形的行，文字靠上给条形留位置；纯文字行的第一行和左边的行名在同一条基线上。
    const firstBaseline = y0 + (hasBars ? 22 : CELL_PAD_Y + 14)
    const cells: string[] = []
    row.values.forEach((v, i) => {
      const cx = (colX[i] ?? 0) + 14
      // 比较是在同一行里横着做的（每列是一个方案、各行单位不同），所以格子里一律左对齐：
      // 数字和条形从同一条左边线开始，差值固定靠格子右边，每格位置一致。
      const right = (colX[i] ?? 0) + (colW[i] ?? 120) - 14
      const isBest = best.has(i)
      const lines = cellLines[ri]?.[i] ?? []
      const tspans =
        lines.length === 1
          ? escapeXml(lines[0] ?? '')
          : lines.map((l, k) => `<tspan x="${f1(cx)}" dy="${k === 0 ? 0 : CELL_LINE_H}">${escapeXml(l)}</tspan>`).join('')
      cells.push(`<text class="${isBest ? 't b' : 't'}" x="${f1(cx)}" y="${f1(firstBaseline)}">${tspans}</text>`)
      if (rec !== undefined && i !== rec) {
        const d = deltaText(v, row.values[rec] ?? null)
        if (d) {
          cells.push(`<text class="m small" x="${f1(right)}" y="${f1(y0 + 22)}" text-anchor="end">${escapeXml(d)}</text>`)
        }
      }
      // 这一行全是数字时才画条形：长度按本行最大值的比例。
      if (typeof v === 'number' && hasBars) {
        const barMax = (colW[i] ?? 120) - 28
        const w = Math.max(2, (Math.abs(v) / maxAbs) * barMax)
        cells.push(`<rect class="bar${isBest ? ' best' : ''}" x="${f1(cx)}" y="${f1(y0 + 31)}" width="${f1(w)}" height="${BAR_H}" rx="2"/>`)
      }
    })
    const betterHint = row.better === 'higher' ? '越高越好' : row.better === 'lower' ? '越低越好' : undefined
    parts.push(
      `<g class="row">` +
        `<rect class="rowbg" x="${MARGIN}" y="${y0}" width="${f1(width - 2 * MARGIN)}" height="${h}"/>` +
        `<text class="t2" x="${MARGIN}" y="${f1(y0 + (betterHint ? 20 : CELL_PAD_Y + 14))}">${escapeXml(fitText(row.label, labelW - 16))}</text>` +
        (betterHint ? `<text class="m small" x="${MARGIN}" y="${f1(y0 + 36)}">${betterHint}</text>` : '') +
        cells.join('') +
        `</g>`,
    )
    if (ri < spec.rows.length - 1) {
      parts.push(`<line class="sep" x1="${MARGIN}" x2="${f1(width - MARGIN)}" y1="${y0 + h}" y2="${y0 + h}" stroke-width="1"/>`)
    }
  })

  const w = Math.ceil(width)
  const h = Math.ceil(height)
  // 底色默认透明，图落在回复的背景上；导出成文件时由 export.ts 补上浅色底。
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">` +
    STYLE +
    `<rect class="bg" x="0" y="0" width="${w}" height="${h}" fill="none"/>` +
    parts.join('') +
    `</svg>`
  )
}

// 终端画不了 SVG，退成 markdown 表格：推荐列在表头标出，每行最优值加粗。
export function compareMarkdown(spec: CompareSpec): string {
  const esc = (s: string) => s.replace(/\|/g, '\\|')
  const head = ['', ...spec.columns.map((c, i) => (i === spec.recommend ? `${esc(c)}（推荐）` : esc(c)))]
  const lines = [`| ${head.join(' | ')} |`, `|${head.map(() => ' --- ').join('|')}|`]
  for (const row of spec.rows) {
    const best = bestColumns(row)
    const cells = row.values.map((v, i) => {
      const t = esc(formatCell(v, row.unit))
      return best.has(i) ? `**${t}**` : t
    })
    lines.push(`| ${esc(row.label)} | ${cells.join(' | ')} |`)
  }
  return `${spec.title ? `**${esc(spec.title)}**\n\n` : ''}${lines.join('\n')}`
}

export function compareAlt(spec: CompareSpec): string {
  const rec = spec.recommend === undefined ? '' : `，推荐 ${spec.columns[spec.recommend]}`
  return `对比表${spec.title ? `「${spec.title}」` : ''}：${spec.columns.join('、')} 按 ${spec.rows.length} 项比较${rec}`
}
