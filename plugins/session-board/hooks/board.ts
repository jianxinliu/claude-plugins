import type { ContextUsage, SessionRow } from '../types'

// app 自带的会话管理 MCP 服务器及其工具
export const MCP_SERVER = 'ccd_session_mgmt'
export const TOOL_LIST = 'list_sessions'
export const TOOL_GET = 'get_session'
export const TOOL_USAGE = 'get_usage'
export const TOOL_UNARCHIVE = 'unarchive_session'
export const TOOL_DETACH = 'detach_session'

const DAY_MS = 86_400_000

type Rec = Record<string, unknown>

const isRec = (v: unknown): v is Rec =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): string | undefined =>
  typeof v === 'string' ? v : undefined
const num = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? v : undefined

/** 会话服务的结果超出 MCP 输出上限：引擎只回一段提示，并把全文写进会话的 tool-results 目录。 */
export class OversizeError extends Error {}

/** 把 MCP 的 `content` 文本块拼起来解析成 JSON。 */
export function payloadOf(content: unknown): unknown {
  const blocks = Array.isArray(content) ? content : []
  const raw = blocks.map(block => (isRec(block) ? (str(block.text) ?? '') : '')).join('')
  if (/exceeds maximum allowed tokens/.test(raw)) {
    throw new OversizeError(`结果超出输出上限：${raw.slice(0, 120)}`)
  }
  try {
    return JSON.parse(raw)
  } catch {
    throw new Error(`返回内容不是 JSON：${raw.slice(0, 200)}`)
  }
}

export function toRow(item: unknown, isSelf: boolean): SessionRow | undefined {
  if (!isRec(item)) return undefined
  const id = str(item.sessionId)
  if (id === undefined) return undefined
  return {
    id,
    title: str(item.title) || '(未命名)',
    cwd: str(item.cwd) ?? '',
    branch: str(item.branch),
    isArchived: item.isArchived === true,
    isRunning: isSelf || item.isRunning === true,
    isSelf,
    lastActivityAt: str(item.lastActivityAt),
    prNumber: num(item.prNumber),
    prState: str(item.prState),
    link: str(item.link),
    groupId: isRec(item.group) ? str(item.group.id) : undefined,
    groupName: isRec(item.group) ? str(item.group.name) : undefined,
    isPinned: item.pinned === true,
    // 列表给 startedBy，get_session 给 parentSessionId，两处都要认
    parentId: str(item.startedBy) ?? str(item.parentSessionId),
  }
}

export function parseList(payload: unknown): SessionRow[] {
  if (!Array.isArray(payload)) {
    throw new Error(`list_sessions 应返回数组，实际是 ${typeof payload}`)
  }
  return payload.flatMap(item => toRow(item, false) ?? [])
}

/** get_usage 的 context 段；status 不是 ok（空闲、启动中、已归档）时返回 undefined。 */
export function parseContext(payload: unknown): ContextUsage | undefined {
  if (!isRec(payload) || !isRec(payload.context)) return undefined
  const ctx = payload.context
  if (ctx.status !== 'ok') return undefined
  const tokensUsed = num(ctx.tokensUsed)
  const contextWindow = num(ctx.contextWindow)
  if (tokensUsed === undefined || !contextWindow) return undefined
  return {
    tokensUsed,
    contextWindow,
    percentUsed:
      num(ctx.percentUsed) ?? Math.round((tokensUsed / contextWindow) * 100),
    autoCompactsAtPercent: num(ctx.autoCompactsAtPercent),
  }
}

/** 各会话最后一次读到的上下文用量，存在 $.store 里，跨会话共享。 */
export type ContextMemo = Record<string, { context: ContextUsage; at: number }>

export function parseMemo(value: unknown): ContextMemo {
  if (!isRec(value)) return {}
  const memo: ContextMemo = {}
  for (const [id, entry] of Object.entries(value)) {
    if (!isRec(entry) || num(entry.at) === undefined) continue
    const context = parseContext({ context: { ...(isRec(entry.context) ? entry.context : {}), status: 'ok' } })
    if (context) memo[id] = { context, at: entry.at as number }
  }
  return memo
}

/**
 * 有新读数的记下来，没有的沿用上次的读数并标为过期。
 * 记录只保留本次列表里、且在 `days` 天内的会话，避免越积越多。
 */
export function applyMemo(
  rows: readonly SessionRow[],
  memo: ContextMemo,
  now: number,
  days: number,
): { rows: SessionRow[]; memo: ContextMemo } {
  const next: ContextMemo = {}
  const merged = rows.map(row => {
    if (row.context) {
      next[row.id] = { context: row.context, at: now }
      return { ...row, contextAt: now, isContextStale: false }
    }
    const kept = memo[row.id]
    if (kept === undefined || now - kept.at > days * DAY_MS) return row
    next[row.id] = kept
    return { ...row, context: kept.context, contextAt: kept.at, isContextStale: true }
  })
  return { rows: merged, memo: next }
}

/** 当前会话在最前，其次运行中，再按最近活动倒序。 */
export function sortRows(rows: readonly SessionRow[]): SessionRow[] {
  const rank = (s: SessionRow) => (s.isSelf ? 0 : s.isRunning ? 1 : 2)
  return [...rows].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      (b.lastActivityAt ?? '').localeCompare(a.lastActivityAt ?? ''),
  )
}

/** 当前会话和运行中的会话总是显示；其余按最近活动是否在 `days` 天内。 */
export function isRecent(row: SessionRow, now: number, days: number): boolean {
  if (row.isSelf || (row.isRunning && !row.isArchived)) return true
  const at = row.lastActivityAt === undefined ? NaN : Date.parse(row.lastActivityAt)
  return !Number.isNaN(at) && now - at <= days * DAY_MS
}

/** 合并多次列表结果，同一会话以先出现的为准。 */
export function mergeRows(...lists: readonly SessionRow[][]): SessionRow[] {
  const seen = new Map<string, SessionRow>()
  for (const row of lists.flat()) if (!seen.has(row.id)) seen.set(row.id, row)
  return [...seen.values()]
}

const PR_STATES: Record<string, { label: string; color: 'merged' | 'success' | 'inactive' }> = {
  MERGED: { label: '已合并', color: 'merged' },
  OPEN: { label: '进行中', color: 'success' },
  CLOSED: { label: '已关闭', color: 'inactive' },
}

export function prBadge(row: SessionRow): { text: string; color: 'merged' | 'success' | 'inactive' } | undefined {
  if (row.prNumber === undefined) return undefined
  const state = row.prState === undefined ? undefined : PR_STATES[row.prState]
  return {
    text: `PR #${row.prNumber}${state ? ` ${state.label}` : row.prState ? ` ${row.prState}` : ''}`,
    color: state?.color ?? 'inactive',
  }
}

export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${+(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`
  return String(n)
}

/** 短写的相对时间，窄面板里不折行。 */
export function formatAgo(iso: string | undefined, now: number): string {
  if (iso === undefined) return ''
  const at = Date.parse(iso)
  if (Number.isNaN(at)) return ''
  const min = Math.max(0, Math.floor((now - at) / 60_000))
  if (min < 1) return '刚刚'
  if (min < 60) return `${min}分`
  const hours = Math.floor(min / 60)
  if (hours < 24) return `${hours}小时`
  return `${Math.floor(hours / 24)}天`
}

export function formatClock(ms: number): string {
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function baseName(path: string): string {
  const trimmed = path.replace(/\/+$/, '')
  // worktree 路径形如 <repo>/.claude/worktrees/<name>，显示仓库名更有用
  const worktree = trimmed.match(/([^/]+)\/\.claude\/worktrees\/[^/]+$/)
  if (worktree?.[1]) return worktree[1]
  return trimmed.slice(trimmed.lastIndexOf('/') + 1) || trimmed
}

/** 搜索：标题、项目路径、分支、PR 号，不区分大小写，空格分开的词都要命中。 */
export function matchesQuery(row: SessionRow, query: string): boolean {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return true
  const haystack = [row.title, row.cwd, row.branch ?? '', row.prNumber === undefined ? '' : `#${row.prNumber}`]
    .join(' ')
    .toLowerCase()
  return words.every(word => haystack.includes(word))
}

const BAR_WIDTH = 1000
const BAR_HEIGHT = 12
const BAR_RADIUS = BAR_HEIGHT / 2

/**
 * 上下文用量条的 SVG：圆角轨道，填充是横跨整条的绿→黄→红渐变（越满越红），
 * 自动压缩的位置画一道刻度。宽高比固定，桌面端按面板宽度等比缩放。
 */
export function contextBarSvg(ctx: ContextUsage, isStale = false): string {
  const percent = Math.min(100, Math.max(0, ctx.percentUsed))
  const fillWidth = percent === 0 ? 0 : Math.max(BAR_HEIGHT, (BAR_WIDTH * percent) / 100)
  const compactAt = ctx.autoCompactsAtPercent
  const marker =
    compactAt === undefined || compactAt >= 100
      ? ''
      : `<rect x="${(BAR_WIDTH * compactAt) / 100 - 3}" y="0" width="6" height="${BAR_HEIGHT}" rx="3" fill="#8e8e93" opacity="0.9"/>`
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${BAR_WIDTH}" height="${BAR_HEIGHT}" viewBox="0 0 ${BAR_WIDTH} ${BAR_HEIGHT}">`,
    '<defs>',
    `<linearGradient id="heat" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="${BAR_WIDTH}" y2="0">`,
    '<stop offset="0" stop-color="#34c759"/>',
    '<stop offset="0.5" stop-color="#ffcc00"/>',
    '<stop offset="0.8" stop-color="#ff9500"/>',
    '<stop offset="1" stop-color="#ff3b30"/>',
    '</linearGradient>',
    `<clipPath id="track"><rect width="${BAR_WIDTH}" height="${BAR_HEIGHT}" rx="${BAR_RADIUS}"/></clipPath>`,
    '</defs>',
    `<rect width="${BAR_WIDTH}" height="${BAR_HEIGHT}" rx="${BAR_RADIUS}" fill="#8e8e93" fill-opacity="0.18"/>`,
    `<g clip-path="url(#track)"${isStale ? ' opacity="0.4"' : ''}>`,
    fillWidth > 0
      ? `<rect width="${fillWidth}" height="${BAR_HEIGHT}" rx="${BAR_RADIUS}" fill="url(#heat)"/>`
      : '',
    marker,
    '</g>',
    '</svg>',
  ].join('')
}

/** 用量着色：接近自动压缩线时提醒。 */
export function contextColor(ctx: ContextUsage): 'error' | 'warning' | 'success' {
  const compactAt = ctx.autoCompactsAtPercent ?? 100
  if (ctx.percentUsed >= Math.min(80, compactAt - 10)) return 'error'
  if (ctx.percentUsed >= 50) return 'warning'
  return 'success'
}
