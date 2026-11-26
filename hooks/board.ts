import type { ContextUsage, SessionRow } from '../types'

// app 自带的会话管理 MCP 服务器及其工具
export const MCP_SERVER = 'ccd_session_mgmt'
export const TOOL_LIST = 'list_sessions'
export const TOOL_GET = 'get_session'
export const TOOL_USAGE = 'get_usage'
export const TOOL_UNARCHIVE = 'unarchive_session'

type Rec = Record<string, unknown>

const isRec = (v: unknown): v is Rec =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): string | undefined =>
  typeof v === 'string' ? v : undefined
const num = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? v : undefined

/**
 * 把工具结果统一成 JSON 值。来源有两种：`$.mcp.call` 的 `content` 块，
 * 或 `$.tool.call` 的 `text`（core 拼好的模型可读文本）/ `result`。
 */
export function payloadOf(call: {
  text?: unknown
  result?: unknown
  content?: unknown
}): unknown {
  const blocks = Array.isArray(call.content) ? call.content : Array.isArray(call.result) ? call.result : undefined
  const raw =
    (blocks
      ? blocks.map(block => (isRec(block) ? (str(block.text) ?? '') : '')).join('')
      : undefined) ??
    str(call.text) ??
    str(call.result)
  if (raw === undefined) return call.result
  if (/exceeds maximum allowed tokens/.test(raw)) {
    throw new Error(`结果超出工具输出上限：${raw.slice(0, 120)}`)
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

/** 当前会话在最前，其次运行中，再按最近活动倒序。 */
export function sortRows(rows: readonly SessionRow[]): SessionRow[] {
  const rank = (s: SessionRow) => (s.isSelf ? 0 : s.isRunning ? 1 : 2)
  return [...rows].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      (b.lastActivityAt ?? '').localeCompare(a.lastActivityAt ?? ''),
  )
}

export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${+(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`
  return String(n)
}

export function formatAgo(iso: string | undefined, now: number): string {
  if (iso === undefined) return ''
  const at = Date.parse(iso)
  if (Number.isNaN(at)) return ''
  const min = Math.max(0, Math.floor((now - at) / 60_000))
  if (min < 1) return '刚刚'
  if (min < 60) return `${min} 分钟前`
  const hours = Math.floor(min / 60)
  if (hours < 24) return `${hours} 小时前`
  return `${Math.floor(hours / 24)} 天前`
}

export function formatClock(ms: number): string {
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

export function baseName(path: string): string {
  const trimmed = path.replace(/\/+$/, '')
  // worktree 路径形如 <repo>/.claude/worktrees/<name>，显示仓库名更有用
  const worktree = trimmed.match(/([^/]+)\/\.claude\/worktrees\/[^/]+$/)
  if (worktree?.[1]) return worktree[1]
  return trimmed.slice(trimmed.lastIndexOf('/') + 1) || trimmed
}

/** 用量着色：接近自动压缩线时提醒。 */
export function contextColor(ctx: ContextUsage): 'error' | 'warning' | 'success' {
  const compactAt = ctx.autoCompactsAtPercent ?? 100
  if (ctx.percentUsed >= Math.min(80, compactAt - 10)) return 'error'
  if (ctx.percentUsed >= 50) return 'warning'
  return 'success'
}
