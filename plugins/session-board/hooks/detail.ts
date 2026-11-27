import type { ContextCategory, SessionInfo, SessionRow } from '../types'

type Rec = Record<string, unknown>

const isRec = (v: unknown): v is Rec =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): string | undefined =>
  typeof v === 'string' && v !== '' ? v : undefined
const num = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? v : undefined
const bool = (v: unknown): boolean | undefined => (typeof v === 'boolean' ? v : undefined)

/** 最近这么久内有活动、且进程在跑的会话算「工作中」；会话服务不提供「正在执行」的状态。 */
export const WORKING_WINDOW_MS = 10 * 60_000

export function isWorking(row: SessionRow, now: number): boolean {
  if (!row.isRunning || row.isArchived) return false
  const at = row.lastActivityAt === undefined ? NaN : Date.parse(row.lastActivityAt)
  return !Number.isNaN(at) && now - at <= WORKING_WINDOW_MS
}

/** get_session 的结果里悬停卡片要用的属性；不是对象时返回 undefined。 */
export function parseInfo(payload: unknown): SessionInfo | undefined {
  if (!isRec(payload)) return undefined
  const fast = isRec(payload.fastMode) ? str(payload.fastMode.state) : str(payload.fastMode)
  const info: SessionInfo = {
    model: str(payload.model),
    effort: str(payload.effort),
    createdAt: str(payload.createdAt),
    branch: str(payload.branch),
    isRemote: bool(payload.isRemote),
    fastMode: fast,
    permissionMode: str(payload.permissionMode),
    remoteControlState: str(payload.remoteControlState),
    parentSessionId: str(payload.parentSessionId) ?? str(payload.startedBy),
    detached: bool(payload.detached),
    name: str(payload.name),
    groupName: isRec(payload.group) ? str(payload.group.name) : str(payload.groupName),
  }
  // 去掉空字段，缓存进 $.store 时更小
  return Object.fromEntries(Object.entries(info).filter(([, v]) => v !== undefined)) as SessionInfo
}

export type InfoCache = Record<string, SessionInfo>

export function parseInfoCache(value: unknown): InfoCache {
  if (!isRec(value)) return {}
  const cache: InfoCache = {}
  for (const [id, entry] of Object.entries(value)) {
    const info = parseInfo(entry)
    if (info) cache[id] = info
  }
  return cache
}

/** get_usage 的 context.categories；会话不在运行时为空。 */
export function parseCategories(payload: unknown): ContextCategory[] {
  if (!isRec(payload) || !isRec(payload.context)) return []
  const list = payload.context.categories
  if (!Array.isArray(list)) return []
  return list.flatMap(item => {
    if (!isRec(item)) return []
    const name = str(item.name)
    const tokens = num(item.tokens)
    return name !== undefined && tokens !== undefined && tokens > 0 ? [{ name, tokens }] : []
  })
}

const MODEL_FAMILIES = ['opus', 'sonnet', 'haiku', 'fable']

/** `…claude-opus-5-5[1m]` → `Opus 5.5 · 1M`；认不出的取最后一段。 */
export function shortModel(model: string | undefined): string | undefined {
  if (model === undefined) return undefined
  const isLong = /\[1m\]/i.test(model)
  const match = model.match(new RegExp(`(${MODEL_FAMILIES.join('|')})-(\\d+)(?:-(\\d+))?`, 'i'))
  const base = match
    ? `${match[1]!.charAt(0).toUpperCase()}${match[1]!.slice(1).toLowerCase()} ${match[2]}${match[3] ? `.${match[3]}` : ''}`
    : (model.replace(/\[.*\]$/, '').split(/[./]/).pop() ?? model)
  return isLong ? `${base} · 1M` : base
}

const EFFORTS: Record<string, string> = {
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '超高',
  max: '极高',
}

export function effortLabel(effort: string | undefined): string | undefined {
  if (effort === undefined) return undefined
  return EFFORTS[effort] ?? effort
}

const CATEGORY_LABELS: Record<string, string> = {
  Messages: '消息',
  'System tools': '系统工具',
  'MCP tools': 'MCP 工具',
  'System prompt': '系统提示',
  'Memory files': '记忆文件',
  Skills: '技能',
  'Custom agents': '自定义 agent',
  'Slash commands': '斜杠命令',
}

export function categoryLabel(name: string): string {
  return CATEGORY_LABELS[name] ?? name
}

/** 详情里各类别的配色，和堆叠条一一对应。 */
export const CATEGORY_COLORS = ['#5b8def', '#a77bf3', '#f2a33a', '#3fbf8a', '#ef6b8a', '#56c2d6', '#c9a227']

export function categoryColor(index: number): string {
  return CATEGORY_COLORS[index % CATEGORY_COLORS.length]!
}

/** 上下文按类别的堆叠条：每段宽度按占整个窗口的比例，剩余部分是浅灰轨道。 */
export function stackedBarSvg(categories: readonly ContextCategory[], window: number): string {
  const width = 1000
  const height = 14
  let x = 0
  const segments = categories.map((category, index) => {
    const w = window > 0 ? Math.max(2, (width * category.tokens) / window) : 0
    const rect = `<rect x="${x.toFixed(1)}" width="${w.toFixed(1)}" height="${height}" fill="${categoryColor(index)}"/>`
    x += w
    return rect
  })
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<clipPath id="track"><rect width="${width}" height="${height}" rx="${height / 2}"/></clipPath>`,
    `<g clip-path="url(#track)">`,
    `<rect width="${width}" height="${height}" fill="#8e8e93" fill-opacity="0.18"/>`,
    ...segments,
    '</g>',
    '</svg>',
  ].join('')
}

/** 「工作中」的状态点：实心圆加一圈向外扩散的波纹。 */
export function pulseDotSvg(color: string): string {
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 12 12">',
    `<circle cx="6" cy="6" r="3" fill="${color}"/>`,
    `<circle cx="6" cy="6" r="3" fill="none" stroke="${color}" stroke-width="1.2">`,
    '<animate attributeName="r" from="3" to="5.8" dur="1.6s" repeatCount="indefinite"/>',
    '<animate attributeName="opacity" from="0.9" to="0" dur="1.6s" repeatCount="indefinite"/>',
    '</circle>',
    '</svg>',
  ].join('')
}

export function formatDateTime(iso: string | undefined): string | undefined {
  if (iso === undefined) return undefined
  const at = Date.parse(iso)
  if (Number.isNaN(at)) return undefined
  const d = new Date(at)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** 时长短写：`2天3小时`、`1小时20分`、`8分`。 */
export function formatDuration(ms: number): string {
  const min = Math.max(0, Math.floor(ms / 60_000))
  const days = Math.floor(min / 1440)
  const hours = Math.floor((min % 1440) / 60)
  const minutes = min % 60
  if (days > 0) return hours > 0 ? `${days}天${hours}小时` : `${days}天`
  if (hours > 0) return minutes > 0 ? `${hours}小时${minutes}分` : `${hours}小时`
  return `${minutes}分`
}
