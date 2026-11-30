import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderSurface, UiPressArgument } from 'claude-code'

import type {
  AttentionState,
  BoardMeta,
  ContextUsage,
  Editing,
  SessionRow,
  SessionStatus,
  SidebarSection,
} from '../types'
import {
  MCP_SERVER,
  OversizeError,
  TOOL_GET,
  TOOL_LIST,
  TOOL_DETACH,
  TOOL_UNARCHIVE,
  TOOL_USAGE,
  applyMemo,
  baseName,
  contextBarSvg,
  contextColor,
  formatAgo,
  formatClock,
  formatTokens,
  isRecent,
  matchesQuery,
  mergeRows,
  parseContext,
  parseList,
  parseMemo,
  payloadOf,
  prBadge,
  sortRows,
  toRow,
} from './board'
import {
  categoryColor,
  categoryLabel,
  effortLabel,
  formatDateTime,
  formatDuration,
  isWorking,
  parseCategories,
  parseInfo,
  parseInfoCache,
  pulseDotSvg,
  shortModel,
  stackedBarSvg,
} from './detail'
import {
  BUCKET_LABELS,
  type SectionChunk,
  type TreeNode,
  buildTree,
  parentOf,
  withDescendants,
  SIDEBAR_SERVER,
  TOOL_CREATE_SECTION,
  TOOL_DELETE_SECTION,
  TOOL_MOVE,
  TOOL_PIN,
  TOOL_RENAME,
  TOOL_RENAME_SECTION,
  TOOL_SECTIONS,
  UNGROUPED_ID,
  layoutSection,
  parseSections,
  placeInSections,
  sectionLabel,
  sectionsFromRows,
} from './sidebar'

const PANE = 'session-board'
const PANE_TITLE = '会话'
// 共享快照超过这么久才重新拉取
const REFRESH_MS = 60_000
// 每个会话多久看一次共享快照和各会话上报的状态；只读 $.store，不调用会话服务
const TICK_MS = 5_000
const FIRST_TICK_MS = 1_000
// 负责刷新的会话持有租约的时长；过期后由下一个看到快照过期的会话接手
const LEASE_MS = 45_000
const RECENT_DAYS = 14
// list_sessions 的结果受 MCP 输出上限约束（每个会话约 480 字符，约 200 个会超限）。
// 超限时引擎会把全文写进会话的 tool-results 目录，所以每次只取最近一批，超限再减半重试。
const LIST_LIMITS = [100, 50] as const
// 结果超过约 3.2 万～5.3 万字符（实测：3.2 万没写，5.3 万写了），引擎就会把全文另存进调用方会话的
// tool-results 目录，不管有没有超限。所以完整列表只在还没有快照时取一次，平时只取最近活动的这么多个
// （每个约 530 字符，约 1.6 万字符），按 id 合并进快照
const RECENT_LIMIT = 30
// 停止的会话每次刷新最多用 get_session 核对这么多个（缓存里没有的优先，其次最久没核对的），
// 列表只取最近一批，名称、分区、归档等在原生侧边栏里的改动靠这里补上
const INFO_BATCH = 15
// 面板窄于这个列数时隐藏项目、分支和 PR
const NARROW_COLUMNS = 44
// 每个分区、已归档每次显示的条数
const LIST_PAGE = 20
// $.store 的键：各会话最后一次上下文读数；各会话的 get_session 详情
const MEMO_KEY = 'context-memo'
const INFO_KEY = 'session-info'
// $.store 的键：最近一次刷新的结果（各会话共用）、刷新租约、面板是否自动打开
const SNAPSHOT_KEY = 'snapshot'
const LEASE_KEY = 'refresh-lease'
const PANE_OPEN_KEY = 'pane-open'
// $.store 的键：折叠起来的分区，各会话共用
const COLLAPSED_KEY = 'collapsed-sections'
// 各会话上报自己状态的键前缀：status:<会话 id>
const STATUS_PREFIX = 'status:'
// 回合结束后这么久内标「待回复」，再久就当普通空闲
const DONE_FRESH_MS = 60 * 60_000
// 快照格式变了就换版本号，旧快照直接丢弃。sections 是 0.9.0 加的可选字段，版本号不变：
// 换版本号会让还没重启的旧版会话把新快照当无效，双方轮流重新拉取
const SNAPSHOT_VERSION = 1
// 「进行中」分组的 id，折叠状态和分区一起存
const IN_PROGRESS_ID = 'in-progress'
// 折叠了子会话的父会话，和分区一起存在折叠列表里：fold:<会话 id>
const FOLD_PREFIX = 'fold:'
// 父会话和子会话合成的卡片：浅灰边框、极浅的底
const FAMILY_BORDER = 'rgba(142, 142, 147, 0.35)'
const FAMILY_BACKGROUND = 'rgba(142, 142, 147, 0.06)'
// 悬停行的浅灰底，接近原生侧边栏
const ROW_HOVER_COLOR = 'rgba(142, 142, 147, 0.12)'
// 菜单分组之间的细线
const MENU_DIVIDER =
  '<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="2" viewBox="0 0 1000 2" preserveAspectRatio="none"><rect y="1" width="1000" height="1" fill="#8e8e93" fill-opacity="0.25"/></svg>'
// 「工作中」状态点的颜色（Claude 橙）
const WORKING_COLOR = '#d97757'

const sessionsAtom = atom({ plugin: 'session-board', key: 'sessions' } as const, [], {
  shape: 'sessions-5',
})
const metaAtom = atom(
  { plugin: 'session-board', key: 'meta' } as const,
  { fetchedAt: 0 } as BoardMeta,
  { shape: 'meta-2' },
)
const tabAtom = atom({ plugin: 'session-board', key: 'tab' } as const, 'active' as Tab)
// 展开详情的会话；空串表示都收起
const expandedAtom = atom({ plugin: 'session-board', key: 'expanded' } as const, '')
const statusesAtom = atom(
  { plugin: 'session-board', key: 'statuses' } as const,
  {} as Record<string, SessionStatus>,
  { shape: 'statuses-1' },
)
const archivedShownAtom = atom(
  { plugin: 'session-board', key: 'archivedShown' } as const,
  LIST_PAGE,
)
const sectionShownAtom = atom(
  { plugin: 'session-board', key: 'sectionShown' } as const,
  {} as Record<string, number>,
  { shape: 'section-shown-1' },
)
const sectionsAtom = atom(
  { plugin: 'session-board', key: 'sections' } as const,
  [] as SidebarSection[],
  { shape: 'sections-1' },
)
const collapsedAtom = atom(
  { plugin: 'session-board', key: 'collapsed' } as const,
  [] as string[],
  { shape: 'collapsed-1' },
)
// 展开了详情卡片的会话；空串表示没有
const detailAtom = atom({ plugin: 'session-board', key: 'detail' } as const, '')
// true：桌面 app 里的会话服务暂时断开，已打开的面板只显示一行说明，恢复后自动切回
const unavailableAtom = atom({ plugin: 'session-board', key: 'unavailable' } as const, false)
const UNAVAILABLE_TEXT = '暂时连不上 app 的会话服务，稍后自动重试。'
const NOT_EDITING: Editing = { kind: 'none' }
const editingAtom = atom({ plugin: 'session-board', key: 'editing' } as const, NOT_EDITING, {
  shape: 'editing-2',
})
const queryAtom = atom({ plugin: 'session-board', key: 'query' } as const, '')

type Engine = EngineInterface

/** 调用 app 的 MCP 工具，出错时带上工具名和返回的说明抛出；返回原样的 content。 */
async function callRaw(
  $: Engine,
  server: string,
  tool: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  const result = await $.mcp.call(server, tool, args)
  if (result.isError === true) {
    const text = result.content
      .map(block => ('text' in block && typeof block.text === 'string' ? block.text : ''))
      .join('')
    throw new Error(`${tool} 出错：${text.slice(0, 200)}`)
  }
  return result.content
}

async function callService(
  $: Engine,
  tool: string,
  args: Record<string, unknown>,
  server = MCP_SERVER,
): Promise<unknown> {
  return payloadOf(await callRaw($, server, tool, args))
}

const sessionArg = (row: SessionRow) => ({ session_id: row.isSelf ? 'self' : row.id })
const isLive = (row: SessionRow) => row.isRunning && !row.isArchived

type Listed = { rows: SessionRow[]; isCut: boolean }

/** 取最近一批会话；`isCut` 表示两周内的会话可能不止这些。 */
async function listRecent($: Engine, includeArchived: boolean, now: number): Promise<Listed> {
  let oversize: unknown
  for (const limit of LIST_LIMITS) {
    try {
      const rows = parseList(
        await callService($, TOOL_LIST, { include_archived: includeArchived, limit }),
      )
      const oldest = rows.at(-1)
      const isCut = rows.length >= limit && oldest !== undefined && isRecent(oldest, now, RECENT_DAYS)
      return { rows, isCut }
    } catch (err) {
      if (!(err instanceof OversizeError)) throw err
      oversize = err
    }
  }
  throw oversize
}

/**
 * 用 get_session 补上详情（模型、强度、创建时间等），并核对会话本身的字段：
 * 运行中的每次都查；已停止的每次挑 INFO_BATCH 个（缓存里没有的优先，其次最久没核对的）。
 * 查不到的会话（已删除）从结果里去掉。
 */
async function withSessionInfo(
  $: Engine,
  rows: readonly SessionRow[],
  selfPayload: unknown,
  now: number,
): Promise<SessionRow[]> {
  const cache = parseInfoCache(await $.store.get(INFO_KEY))
  const selfInfo = parseInfo(selfPayload)
  const self = rows.find(r => r.isSelf)
  if (self && selfInfo) cache[self.id] = selfInfo

  const recent = rows.filter(r => !r.isSelf && isRecent(r, now, RECENT_DAYS))
  const stale = recent
    .filter(r => !isLive(r) && (cache[r.id] === undefined || (r.checkedAt ?? 0) < now))
    .sort((x, y) => Number(cache[y.id] === undefined) - Number(cache[x.id] === undefined) || (x.checkedAt ?? 0) - (y.checkedAt ?? 0))
  const targets = [...recent.filter(isLive), ...stale.slice(0, INFO_BATCH)]
  const checked = new Map<string, SessionRow>()
  const gone = new Set<string>()
  await Promise.all(
    targets.map(async row => {
      try {
        const payload = await callService($, TOOL_GET, sessionArg(row))
        const info = parseInfo(payload)
        if (info) cache[row.id] = info
        const fresh = toRow(payload, false)
        if (fresh) checked.set(row.id, fresh)
      } catch (err) {
        // 只认会话服务的原话「Session <id> not found」：工具、服务暂时找不到时不能当成会话被删了，
        // 删掉的行平时不会再从列表里补回来
        const message = err instanceof Error ? err.message : String(err)
        if (message.includes(`Session ${row.id} not found`)) gone.add(row.id)
      }
    }),
  )

  const kept: typeof cache = {}
  for (const row of rows) if (cache[row.id] && !gone.has(row.id)) kept[row.id] = cache[row.id]!
  await $.store.set(INFO_KEY, kept)
  return rows
    .filter(row => !gone.has(row.id))
    .map(row => {
      const fresh = checked.get(row.id)
      // get_session 和列表给的是同一组字段：拿它更新会话本身，保留上下文读数等本地字段
      const base = fresh ? { ...row, ...fresh, isSelf: row.isSelf, checkedAt: now } : row
      return kept[row.id] ? { ...base, info: kept[row.id] } : base
    })
}

type Snapshot = {
  version: number
  rows: SessionRow[]
  // 原生侧边栏的分区；app 窗口没开、取不到时按会话上的分组拼出。旧版写的快照没有这个字段
  sections: SidebarSection[]
  fetchedAt: number
  note?: string
}

function parseSnapshot(value: unknown): Snapshot | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const snap = value as Partial<Snapshot>
  if (snap.version !== SNAPSHOT_VERSION || !Array.isArray(snap.rows)) return undefined
  if (typeof snap.fetchedAt !== 'number') return undefined
  return { ...(snap as Snapshot), sections: Array.isArray(snap.sections) ? snap.sections : [] }
}

type Lease = { owner: string; until: number }

function parseLease(value: unknown): Lease | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const lease = value as Partial<Lease>
  return typeof lease.owner === 'string' && typeof lease.until === 'number'
    ? { owner: lease.owner, until: lease.until }
    : undefined
}

// 本会话在会话服务里的 id（local_…），用来在共享快照里认出「当前」
let selfId = ''
// 刷新租约的持有者：本进程的随机 id。不用 selfId：认不出自己的进程 selfId 为空，
// 会把别的空持有者当成自己，好几个会话同时刷新
const instanceId = `instance-${Math.random().toString(36).slice(2)}`
// 认不出自己时下次重试的时刻和间隔
const IDENTIFY_MAX_DELAY_MS = 5 * 60_000
let identifyRetryAt = 0
let identifyDelay = TICK_MS
// 会话服务（ccd_session_mgmt、ccd_sidebar）由桌面 app 提供；终端里的 Claude Code 没有，插件也不支持它。
// 连不上时不注册命令、不刷新、不抢租约、不打开面板。桌面 app 刚启动时服务可能还没连上，所以隔一会儿再查，最长 1 分钟
const NO_SERVICE_MAX_DELAY_MS = 60_000
let hasService = true

/** 把共享快照放进本会话的状态；「当前」按本会话的 id 重新标。 */
async function adopt($: Engine, snap: Snapshot): Promise<void> {
  const rows = snap.rows.map(row => ({ ...row, isSelf: row.id === selfId }))
  await update($, sessionsAtom, () => sortRows(rows))
  await update($, sectionsAtom, () => snap.sections)
  await update($, metaAtom, () => ({ fetchedAt: snap.fetchedAt, note: snap.note }))
}

const ATTENTION_STATES: readonly AttentionState[] = ['working', 'permission', 'question', 'notify', 'done']

function parseStatus(value: unknown): SessionStatus | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const status = value as Partial<SessionStatus>
  if (!ATTENTION_STATES.includes(status.state as AttentionState) || typeof status.at !== 'number') {
    return undefined
  }
  return { state: status.state!, at: status.at, text: typeof status.text === 'string' ? status.text : undefined }
}

// 上次写出的状态，相同就不再写，避免每个工具调用都写 $.store
let lastStatus = ''

/** 本会话上报自己的状态，供各会话的面板读取。 */
async function setStatus($: Engine, state: AttentionState, text?: string): Promise<void> {
  if (selfId === '') return
  const signature = `${state}\u0000${text ?? ''}`
  if (signature === lastStatus) return
  lastStatus = signature
  await $.store.set(`${STATUS_PREFIX}${selfId}`, { state, at: await $.clock.now(), text })
}

/** 事件钩子里上报状态不等待结果（不拖慢工具调用），失败写进调试日志。 */
function report($: Engine, state: AttentionState, text?: string): void {
  setStatus($, state, text).catch(err =>
    $.ui.log(`session-board：上报状态 ${state} 失败：${err instanceof Error ? err.message : String(err)}`, {
      to: 'debug',
    }),
  )
}

/** 读各会话上报的状态，有变化才写进本会话的状态。 */
async function pullStatuses($: Engine): Promise<void> {
  const keys = (await $.store.keys()).filter(key => key.startsWith(STATUS_PREFIX))
  const statuses: Record<string, SessionStatus> = {}
  for (const key of keys) {
    const status = parseStatus(await $.store.get(key))
    if (status) statuses[key.slice(STATUS_PREFIX.length)] = status
  }
  const current = await read($, statusesAtom)
  if (JSON.stringify(current) !== JSON.stringify(statuses)) {
    await update($, statusesAtom, () => statuses)
  }
}

/**
 * 每个会话定时调用：快照还新就直接用；过期了且租约空闲（或本来就归自己）才去刷新，
 * 这样同一时刻只有一个会话在调用会话服务。
 */
async function tick($: Engine): Promise<void> {
  const now = await $.clock.now()
  // 没认出自己、或连不上会话服务时就再查，间隔逐次加倍：认不出自己就上报不了状态、也认不出「当前」；
  // 服务可能只是暂时断开（app 刚启动、服务重连），连上后要恢复
  if ((selfId === '' || !hasService) && now >= identifyRetryAt) {
    await identifySelf($)
    if (selfId === '' || !hasService) {
      identifyDelay = Math.min(identifyDelay * 2, hasService ? IDENTIFY_MAX_DELAY_MS : NO_SERVICE_MAX_DELAY_MS)
      identifyRetryAt = now + identifyDelay
    }
  }
  if (!hasService) return
  await pullStatuses($)
  await pullCollapsed($)
  const snap = parseSnapshot(await $.store.get(SNAPSHOT_KEY))
  if (snap === undefined || now - snap.fetchedAt >= REFRESH_MS) {
    const lease = parseLease(await $.store.get(LEASE_KEY))
    if (lease === undefined || lease.until <= now || lease.owner === instanceId) {
      await $.store.set(LEASE_KEY, { owner: instanceId, until: now + LEASE_MS })
      await refresh($)
      return
    }
  }
  if (snap !== undefined && snap.fetchedAt > (await read($, metaAtom)).fetchedAt) {
    await adopt($, snap)
  }
}

/** 引擎说「没有这个服务 / 工具」时的报错，例如终端里的 Claude Code。 */
function isNoServiceError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err)
  return /no connected MCP (tool|server)/i.test(message)
}

/** 认出本会话，并顺带判断有没有会话服务。 */
async function identifySelf($: Engine): Promise<void> {
  try {
    const self = toRow(await callService($, TOOL_GET, { session_id: 'self' }), true)
    identifyDelay = TICK_MS
    await setHasService($, true)
    if (self) selfId = self.id
  } catch (err) {
    if (isNoServiceError(err)) await setHasService($, false)
  }
}

async function setHasService($: Engine, value: boolean): Promise<void> {
  if (hasService === value) return
  hasService = value
  await update($, unavailableAtom, () => !value)
  // 启动时服务还没连上、跳过了摆快照和打开面板的，连上后补上
  if (value && !hasStarted) await showBoard($)
}

// 是否已经摆过快照、按用户设置打开过面板
let hasStarted = false

/** 会话启动时：先认出自己，有会话服务才注册命令、摆上共享快照（立即有内容）、按用户上次的选择打开面板。 */
async function start($: Engine): Promise<void> {
  await identifySelf($)
  // 没有会话服务（终端里，或桌面 app 里服务还没连上）：什么都不做，连上后再补
  if (hasService) await showBoard($)
}

async function showBoard($: Engine): Promise<void> {
  hasStarted = true
  // 只在连得上会话服务的地方（桌面 app）注册 /sessions：终端里的 Claude Code 不支持，不出现这个命令
  await $.command.register({ name: 'sessions', description: '打开会话面板' })
  const snap = parseSnapshot(await $.store.get(SNAPSHOT_KEY))
  if (snap !== undefined) await adopt($, snap)
  await pullCollapsed($)
  if ((await $.store.get(PANE_OPEN_KEY)) !== false) {
    await $.ui.open({ id: PANE, title: PANE_TITLE })
  }
}

let isRefreshing = false
// 刷新进行中又要求刷新（例如刚改了分区）：这一轮结束后再刷一次，免得读到改之前的结果
let isRefreshQueued = false

async function refresh($: Engine): Promise<void> {
  if (isRefreshing) {
    isRefreshQueued = true
    return
  }
  isRefreshing = true
  try {
    const now = await $.clock.now()
    const prev = parseSnapshot(await $.store.get(SNAPSHOT_KEY))
    // list_sessions 不含当前会话，单独补上
    const selfPayload = await callService($, TOOL_GET, { session_id: 'self' }).catch(
      () => undefined,
    )
    const self = toRow(selfPayload, true)
    const stamp = (row: SessionRow): SessionRow => ({ ...row, checkedAt: now })
    let listed: SessionRow[]
    let note = prev?.note
    if (prev === undefined || prev.rows.length === 0) {
      // 还没有快照：完整取一次。活跃和已归档分开取，已归档的会话多，混在一起取会挤掉活跃会话
      const active = await listRecent($, false, now)
      const all = await listRecent($, true, now)
      listed = mergeRows(self ? [stamp(self)] : [], active.rows.map(stamp), all.rows.map(stamp))
      note = active.isCut || all.isCut ? `会话较多，只取了最近 ${LIST_LIMITS[0]} 个` : undefined
    } else {
      // 平时：最近活动的一批覆盖快照里的同一会话，其余沿用快照，两周前且不在运行的丢掉
      const latest = parseList(await callService($, TOOL_LIST, { include_archived: true, limit: RECENT_LIMIT }))
      listed = mergeRows(
        self ? [stamp(self)] : [],
        latest.map(stamp),
        prev.rows.map(row => ({ ...row, isSelf: false })),
      ).filter(row => row.isSelf || isRecent(row, now, RECENT_DAYS))
      // 「会话较多」只在近两周的会话仍有一整批那么多时才保留
      if (listed.length < LIST_LIMITS[0]) note = undefined
    }
    const sections = await callService($, TOOL_SECTIONS, {}, SIDEBAR_SERVER)
      .then(parseSections)
      .catch(async () => {
        const kept = parseSnapshot(await $.store.get(SNAPSHOT_KEY))?.sections ?? []
        return kept.length > 0 ? kept : sectionsFromRows(listed)
      })
    const rows = await withSessionInfo($, listed, selfPayload, now)

    const withContext = await Promise.all(
      rows.map(async (row): Promise<SessionRow> => {
        if (!isLive(row)) return row
        const usage = await callService($, TOOL_USAGE, sessionArg(row)).catch(() => undefined)
        const context = parseContext(usage)
        return context ? { ...row, context, categories: parseCategories(usage) } : row
      }),
    )

    // 读不到新值的会话（空闲、启动中）沿用上次的读数
    const memo = parseMemo(await $.store.get(MEMO_KEY))
    const applied = applyMemo(withContext, memo, now, RECENT_DAYS)
    await $.store.set(MEMO_KEY, applied.memo)

    if (self) selfId = self.id
    const snap: Snapshot = {
      version: SNAPSHOT_VERSION,
      // 「当前」因会话而异，不写进共享快照
      rows: applied.rows.map(row => ({ ...row, isSelf: false })),
      sections,
      fetchedAt: now,
      note,
    }
    await $.store.set(SNAPSHOT_KEY, snap)
    await adopt($, snap)
    await pruneCollapsed($, sections, applied.rows)
  } catch (err) {
    if (isNoServiceError(err)) {
      await setHasService($, false)
      return
    }
    const error = err instanceof Error ? err.message : String(err)
    await update($, metaAtom, meta => ({ ...meta, error }))
  } finally {
    isRefreshing = false
    if (isRefreshQueued) {
      isRefreshQueued = false
      void refresh($)
    }
  }
}

/** 先在本会话改掉显示（不等刷新），再把同样的改动写进共享快照，其他会话的面板也跟着变。 */
async function patchLocal(
  $: Engine,
  patch: { row?: (row: SessionRow) => SessionRow; sections?: (s: SidebarSection[]) => SidebarSection[] },
): Promise<void> {
  if (patch.row) await update($, sessionsAtom, rows => rows.map(patch.row!))
  if (patch.sections) await update($, sectionsAtom, patch.sections)
  const snap = parseSnapshot(await $.store.get(SNAPSHOT_KEY))
  if (snap === undefined) return
  await $.store.set(SNAPSHOT_KEY, {
    ...snap,
    rows: patch.row ? snap.rows.map(patch.row) : snap.rows,
    sections: patch.sections ? patch.sections(snap.sections) : snap.sections,
  })
}

/**
 * 调 app 的侧边栏 / 会话工具改东西：成功后先改本地显示再刷新；失败（包括 app 弹出确认后被拒）提示原因。
 * 返回是否成功。
 */
async function act(
  $: Engine,
  what: string,
  call: () => Promise<unknown>,
  patch: Parameters<typeof patchLocal>[1] = {},
): Promise<boolean> {
  try {
    await call()
  } catch (err) {
    $.ui.toast(`${what}失败：${err instanceof Error ? err.message : String(err)}`)
    return false
  }
  await patchLocal($, patch).catch(err =>
    $.ui.log(`session-board：${what}后更新显示失败：${err instanceof Error ? err.message : String(err)}`, {
      to: 'debug',
    }),
  )
  requestRefresh($).catch(err =>
    $.ui.log(`session-board：${what}后刷新失败：${err instanceof Error ? err.message : String(err)}`, { to: 'debug' }),
  )
  return true
}

/**
 * 改动之后要一次刷新来核对：租约空闲或在本会话手里就自己刷新；
 * 否则把快照标成过期，持有租约的会话下一次检查（5 秒内）就会刷新，保证同一时刻只有一个会话调用会话服务。
 */
async function requestRefresh($: Engine): Promise<void> {
  const now = await $.clock.now()
  const lease = parseLease(await $.store.get(LEASE_KEY))
  if (lease === undefined || lease.until <= now || lease.owner === instanceId) {
    await $.store.set(LEASE_KEY, { owner: instanceId, until: now + LEASE_MS })
    await refresh($)
    return
  }
  const snap = parseSnapshot(await $.store.get(SNAPSHOT_KEY))
  if (snap !== undefined) await $.store.set(SNAPSHOT_KEY, { ...snap, fetchedAt: Math.min(snap.fetchedAt, now - REFRESH_MS) })
}

const idArg = (row: SessionRow) => (row.isSelf ? 'self' : row.id)
const sameRow = (row: SessionRow, change: (r: SessionRow) => SessionRow) => (r: SessionRow) =>
  r.id === row.id ? change(r) : r

async function renameSession($: Engine, row: SessionRow, title: string): Promise<void> {
  const next = title.trim()
  if (next === '' || next === row.title) {
    await update($, editingAtom, () => NOT_EDITING)
    return
  }
  const ok = await act(
    $,
    '改名',
    () => callRaw($, MCP_SERVER, TOOL_RENAME, { session_id: idArg(row), title: next }),
    { row: sameRow(row, r => ({ ...r, title: next })) },
  )
  if (ok) await update($, editingAtom, () => NOT_EDITING)
}

async function setPinned($: Engine, row: SessionRow, isPinned: boolean): Promise<void> {
  await act(
    $,
    isPinned ? '置顶' : '取消置顶',
    () => callRaw($, SIDEBAR_SERVER, TOOL_PIN, { session_id: idArg(row), pinned: isPinned }),
    { row: sameRow(row, r => ({ ...r, isPinned })) },
  )
}

async function moveToSection($: Engine, row: SessionRow, section: SidebarSection): Promise<void> {
  const isUngrouped = section.kind === 'sessions'
  await act(
    $,
    `移到「${sectionLabel(section)}」`,
    () =>
      callRaw($, SIDEBAR_SERVER, TOOL_MOVE, {
        session_ids: [idArg(row)],
        section_id: isUngrouped ? UNGROUPED_ID : section.id,
      }),
    {
      // app 的规则：移进分区会取消置顶，移回未分组保留置顶
      row: sameRow(row, r => ({
        ...r,
        groupId: isUngrouped ? undefined : section.id,
        groupName: isUngrouped ? undefined : section.name,
        isPinned: isUngrouped ? r.isPinned : false,
      })),
    },
  )
}

const SECTION_NAME_MAX = 200

function checkSectionName($: Engine, name: string): string | undefined {
  const trimmed = name.trim()
  if (trimmed === '') return undefined
  if (trimmed.length > SECTION_NAME_MAX) {
    $.ui.toast(`分区名称最多 ${SECTION_NAME_MAX} 个字`)
    return undefined
  }
  return trimmed
}

async function createSection($: Engine, name: string): Promise<void> {
  const trimmed = checkSectionName($, name)
  if (trimmed === undefined) return
  const ok = await act($, `新建分区「${trimmed}」`, () =>
    callRaw($, SIDEBAR_SERVER, TOOL_CREATE_SECTION, { name: trimmed }),
  )
  if (ok) await update($, editingAtom, () => NOT_EDITING)
}

async function renameSection($: Engine, section: SidebarSection, name: string): Promise<void> {
  const trimmed = checkSectionName($, name)
  if (trimmed === undefined || trimmed === section.name) return
  const ok = await act(
    $,
    `分区改名为「${trimmed}」`,
    () => callRaw($, SIDEBAR_SERVER, TOOL_RENAME_SECTION, { section_id: section.id, name: trimmed }),
    {
      sections: list => list.map(s => (s.id === section.id ? { ...s, name: trimmed } : s)),
      row: r => (r.groupId === section.id ? { ...r, groupName: trimmed } : r),
    },
  )
  if (ok) await update($, editingAtom, () => NOT_EDITING)
}

async function deleteSection($: Engine, section: SidebarSection): Promise<void> {
  const ok = await act(
    $,
    `删除分区「${sectionLabel(section)}」`,
    () => callRaw($, SIDEBAR_SERVER, TOOL_DELETE_SECTION, { section_id: section.id }),
    {
      // app 的规则：分区删掉后里面的会话回到未分组
      sections: list => list.filter(s => s.id !== section.id),
      row: r => (r.groupId === section.id ? { ...r, groupId: undefined, groupName: undefined } : r),
    },
  )
  if (ok) await update($, editingAtom, () => NOT_EDITING)
}

/** 把子会话移到顶层：不再挂在父会话下。app 只允许本会话或本会话启动的子会话，且不能撤回。 */
async function detachSession($: Engine, row: SessionRow): Promise<void> {
  await act(
    $,
    '移到顶层',
    async () => {
      await callRaw($, MCP_SERVER, TOOL_DETACH, { session_id: idArg(row) })
      // 已停止会话的详情缓存不会重新获取，而列表每次都带回 startedBy：把 detached 写进缓存，刷新后才不会又挂回去
      const cache = parseInfoCache(await $.store.get(INFO_KEY))
      cache[row.id] = { ...cache[row.id], detached: true }
      await $.store.set(INFO_KEY, cache)
    },
    { row: sameRow(row, r => ({ ...r, parentId: undefined, info: { ...r.info, detached: true } })) },
  )
}

const parseCollapsed = (value: unknown): string[] | undefined =>
  Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : undefined

/** 折叠 / 展开：以 store 里的最新列表为准再改，别的会话刚折叠的不会被本会话的旧列表冲掉。 */
async function toggleCollapsed($: Engine, id: string): Promise<void> {
  const ids = parseCollapsed(await $.store.get(COLLAPSED_KEY)) ?? (await read($, collapsedAtom))
  const next = ids.includes(id) ? ids.filter(x => x !== id) : [...ids, id]
  await $.store.set(COLLAPSED_KEY, next)
  await update($, collapsedAtom, () => next)
}

/** 读别的会话改过的折叠列表，有变化才写进本会话的状态。 */
async function pullCollapsed($: Engine): Promise<void> {
  const stored = parseCollapsed(await $.store.get(COLLAPSED_KEY))
  if (stored === undefined) return
  if (JSON.stringify(stored) !== JSON.stringify(await read($, collapsedAtom))) {
    await update($, collapsedAtom, () => stored)
  }
}

/** 去掉已删分区、已不在列表里的父会话对应的折叠记录，免得越积越多。 */
async function pruneCollapsed($: Engine, sections: readonly SidebarSection[], rows: readonly SessionRow[]): Promise<void> {
  const stored = parseCollapsed(await $.store.get(COLLAPSED_KEY))
  if (stored === undefined) return
  const valid = new Set([IN_PROGRESS_ID, ...sections.map(sec => sec.id), ...rows.map(r => `${FOLD_PREFIX}${r.id}`)])
  const kept = stored.filter(id => valid.has(id))
  if (kept.length === stored.length) return
  await $.store.set(COLLAPSED_KEY, kept)
  await update($, collapsedAtom, () => kept)
}

/**
 * 在 app 里切到该会话：用系统的 open 打开它的 claude:// 深链接。
 * app 的会话工具只能切到本会话启动的子会话，深链接对任意会话都有效。
 * 打不开时（非 macOS、没有 $.process）把链接复制到剪贴板。
 */
async function openSession($: Engine, row: SessionRow, surface: RenderSurface): Promise<void> {
  const link = row.link ?? `claude://claude.ai/epitaxy/${row.id}`
  try {
    const result = await $.process.run(['open', link], { timeoutMs: 10_000 })
    if (result.exitCode !== 0) {
      throw new Error(result.stderr.trim() || `open 退出码 ${result.exitCode}`)
    }
  } catch (err) {
    await $.ui.copy({ text: link, surface })
    $.ui.toast(
      `没能直接打开「${row.title}」（${err instanceof Error ? err.message : String(err)}），已复制会话链接`,
    )
  }
}

async function pressUnarchive($: Engine, row: SessionRow): Promise<void> {
  const ok = await act($, `恢复「${row.title}」`, () => callService($, TOOL_UNARCHIVE, { session_id: row.id }), {
    row: sameRow(row, r => ({ ...r, isArchived: false })),
  })
  if (ok) $.ui.toast(`已恢复：${row.title}`)
}

const FAST_MODE: Record<string, string> = { on: '开', off: '关', cooldown: '冷却中' }
const ASK_TOOL = 'AskUserQuestion'
// 「需要你」的状态点颜色（琥珀）
const ATTENTION_COLOR = '#f5a623'
type Tab = 'active' | 'archived'

// 标签下的指示线：当前栏是橙色实线，其余是浅灰细线
const TAB_LINE_ACTIVE =
  '<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="4" viewBox="0 0 1000 4" preserveAspectRatio="none"><rect width="1000" height="4" rx="2" fill="#d97757"/></svg>'
const TAB_LINE =
  '<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="4" viewBox="0 0 1000 4" preserveAspectRatio="none"><rect y="3" width="1000" height="1" fill="#8e8e93" fill-opacity="0.25"/></svg>'

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    void start($)
    $.clock.after(FIRST_TICK_MS, () => void tick($))
    $.clock.every(TICK_MS, () => void tick($))

    return next(e)
  })

  on('command.run', { command: 'sessions' }, async $ => {
    if (!hasService) return { text: UNAVAILABLE_TEXT }
    await $.store.set(PANE_OPEN_KEY, true)
    await $.ui.open({ id: PANE, title: PANE_TITLE })
    void tick($)

    return { text: '会话面板已打开。' }
  })

  // 用户手动关掉面板后，之后启动的会话不再自动打开；/sessions 重新打开
  on('ui.close', async ($, e, next) => {
    // 「是否自动打开」各会话共用：只记桌面端的选择，终端里关掉不影响桌面端
    if (e.id === PANE && e.origin.kind === 'person' && hasService) await $.store.set(PANE_OPEN_KEY, false)
    return next(e)
  })

  // 以下监听本会话的事件，上报「工作中 / 等你授权 / 等你回答 / 有通知 / 待回复」。
  // 只看主回合：子 agent 的回合开始结束不代表会话在等人。
  on('turn.start', ($, e, next) => {
    if (e.agentId === undefined) report($, 'working')
    return next(e)
  })

  on('turn.complete', ($, e, next) => {
    if (e.agentId === undefined) report($, 'done')
    return next(e)
  })

  on('prompt.submit', ($, e, next) => {
    report($, 'working')
    return next(e)
  })

  // 判定为 ask 时会弹权限确认；它在权限模式放行之前触发，所以工具一开始执行就改回工作中
  on('tool.check', async ($, e, next) => {
    const verdict = await next(e)
    // AskUserQuestion 本身就是在问人，由下面的 tool.call 钩子标成「等你回答」
    if (verdict.decision === 'ask' && e.agentId === undefined && e.tool !== ASK_TOOL) {
      report($, 'permission', e.tool)
    }
    return verdict
  })

  on('tool.run', ($, e, next) => {
    if (e.tool !== ASK_TOOL) report($, 'working')
    return next(e)
  })

  on('tool.call', { tool: ASK_TOOL }, async ($, e, next) => {
    report($, 'question')
    const result = await next(e)
    report($, 'working')
    return result
  })

  on('ui.notify', ($, e, next) => {
    report($, 'notify', e.text)
    return next(e)
  })

  on('session.end', async ($, e, next) => {
    if (selfId !== '') await $.store.delete(`${STATUS_PREFIX}${selfId}`)
    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const table = $.ui.resolve(e)
    const { Box, Text, Button, Progress, Input, Select } = table
    // 终端画不出 Svg（元素表里有这个键，但不绘制），退回文字和 Progress
    const Svg = e.surface !== 'terminal' && 'Svg' in table ? table.Svg : undefined
    if (await read($, unavailableAtom)) {
      return (
        <Box paddingTop={1}>
          <Text dimColor wrap="wrap">
            {UNAVAILABLE_TEXT}
          </Text>
        </Box>
      )
    }
    const sessions = await read($, sessionsAtom)
    const meta = await read($, metaAtom)
    const archivedShown = await read($, archivedShownAtom)
    const sectionShown = await read($, sectionShownAtom)
    const storedSections = await read($, sectionsAtom)
    const collapsed = await read($, collapsedAtom)
    const editing = await read($, editingAtom)
    const query = await read($, queryAtom)
    const isSearching = query.trim() !== ''
    const tab = await read($, tabAtom)
    const expanded = await read($, expandedAtom)
    const detailId = await read($, detailAtom)
    const statuses = await read($, statusesAtom)
    const isNarrow = e.props.bodyColumns < NARROW_COLUMNS

    const now = meta.fetchedAt
    const visible = sessions
      .filter(s => isRecent(s, now, RECENT_DAYS))
      .filter(s => matchesQuery(s, query))
    // 会话自己上报的状态；进程不在了的会话不看（上报的可能是退出前的旧状态）
    const statusOf = (s: SessionRow) => (isLive(s) ? statuses[s.id] : undefined)
    const needsYou = (s: SessionRow) => {
      const state = statusOf(s)?.state
      return state === 'permission' || state === 'question' || state === 'notify'
    }
    // 有上报就按上报；没装新版插件的会话没有上报，退回按最近活动时间判断
    const isBusy = (s: SessionRow) => {
      const status = statusOf(s)
      return status ? status.state === 'working' : isWorking(s, now)
    }
    const awaitsReply = (s: SessionRow) => {
      const status = statusOf(s)
      return status?.state === 'done' && now - status.at <= DONE_FRESH_MS
    }

    const active = visible.filter(s => !s.isArchived)
    const attention = active.filter(needsYou)
    const working = active.filter(s => !needsYou(s) && isBusy(s))
    const archived = visible.filter(s => s.isArchived)
    // 还没取到分区列表（旧快照、首次加载）时按会话上的分组拼出
    const sections = storedSections.length > 0 ? storedSections : sectionsFromRows(sessions)
    const manualSections = sections.filter(sec => sec.kind === 'manual')
    // 需要你、工作中的会话排在最前（「进行中」），不再出现在它们的分区里；其余按分区放
    // 子会话跟着父会话进来，嵌套不被拆散
    const inProgress = withDescendants([...attention, ...working], active)
    const inProgressIds = new Set(inProgress.map(s => s.id))
    const settled = active.filter(s => !inProgressIds.has(s.id))
    const placed = placeInSections(settled, sections)

    if (e.props.placement === 'widget') {
      const peak = Math.max(0, ...visible.filter(isLive).map(s => s.context?.percentUsed ?? 0))
      return (
        <Text size="caption" color={attention.length > 0 ? 'warning' : undefined}>
          {attention.length > 0 ? `需要你 ${attention.length} · ` : ''}工作中 {working.length} · 上下文最高 {peak}%
        </Text>
      )
    }

    const attentionText = (status: SessionStatus) =>
      status.state === 'permission'
        ? `等你授权${status.text ? ` · ${status.text}` : ''}`
        : status.state === 'question'
          ? '等你回答问题'
          : `通知：${status.text ?? ''}`

    /** 点标题在 app 里切到该会话。 */
    const titleText = (s: SessionRow, isBold: boolean) => (
      <Button key={`open:${s.id}`} plain onPress={press => openSession($, s, press.surface)}>
        <Text weight={isBold ? 'semibold' : 'regular'} dimColor={s.isArchived} wrap="truncate-end">
          {s.title}
        </Text>
      </Button>
    )

    const statusDot = (s: SessionRow) => {
      if (needsYou(s)) {
        return Svg ? (
          <Svg source={pulseDotSvg(ATTENTION_COLOR)} alt="需要你" width={12} height={12} />
        ) : (
          <Text color="warning">!</Text>
        )
      }
      if (isBusy(s)) {
        return Svg ? (
          <Svg source={pulseDotSvg(WORKING_COLOR)} alt="工作中" width={12} height={12} />
        ) : (
          <Text color="claude">●</Text>
        )
      }
      if (isLive(s)) return <Text color="success">●</Text>
      return <Text color={s.isArchived ? 'inactive' : 'subtle'}>○</Text>
    }

    const contextBar = (ctx: ContextUsage, isStale: boolean) => {
      const figures = `${ctx.percentUsed}% · ${formatTokens(ctx.tokensUsed)} / ${formatTokens(ctx.contextWindow)}`
      if (Svg === undefined) {
        return (
          <Progress
            label="上下文"
            value={ctx.percentUsed}
            max={100}
            valueText={figures}
            color={contextColor(ctx)}
          />
        )
      }
      return (
        <Svg
          source={contextBarSvg(ctx, isStale)}
          alt={`上下文 ${figures}${isStale ? '（上次读数）' : ''}`}
        />
      )
    }

    const modelLine = (s: SessionRow) =>
      [
        isNarrow ? undefined : baseName(s.cwd),
        shortModel(s.info?.model),
        effortLabel(s.info?.effort),
      ]
        .filter(Boolean)
        .join(' · ')

    /** 两行样式：进程还在的会话。需要你的行加琥珀色边框和一行说明。 */
    const richRow = (s: SessionRow, depth: number) => {
      const pr = prBadge(s)
      const status = statusOf(s)
      const isAttention = needsYou(s)
      return (
        <Box key={`row:${s.id}`} flexDirection="column" marginLeft={depth * 2}>
          <Box
            key={`row-body:${s.id}`}
            paddingY="xs"
            flexDirection="column"
            borderStyle={isAttention ? 'round' : undefined}
            borderColor={isAttention ? 'warning' : undefined}
            paddingX={isAttention ? 1 : 'xs'}
            hover={rowHover(s)}
          >
          <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap={1}>
            <Box flexDirection="row" alignItems="center" gap={1} flexShrink={1} minWidth={0}>
              {statusDot(s)}
              {titleArea(s)}
            </Box>
            <Box flexDirection="row" gap={1} flexShrink={0} alignItems="center">
              {awaitsReply(s) && (
                <Text size="caption" color="suggestion">
                  待回复
                </Text>
              )}
              <Text size="caption" dimColor>
                {s.isSelf ? '当前' : formatAgo(s.lastActivityAt, now)}
              </Text>
              {infoButton(s)}
            </Box>
          </Box>
          {isAttention && status && (
            <Box paddingLeft={2}>
              <Text size="caption" weight="semibold" color="warning" wrap="truncate-end">
                {attentionText(status)}
              </Text>
            </Box>
          )}
          <Box flexDirection="row" justifyContent="space-between" gap={1} paddingLeft={2}>
            <Box flexDirection="row" gap={1} flexShrink={1} minWidth={0}>
              <Text size="caption" dimColor wrap="truncate-end">
                {modelLine(s)}
              </Text>
              {pr && !isNarrow && (
                <Text size="caption" color={pr.color} wrap="truncate-end">
                  {pr.text}
                </Text>
              )}
            </Box>
            {s.context && (
              <Box flexShrink={0}>
                <Text
                  size="caption"
                  weight="medium"
                  tabular
                  color={contextColor(s.context)}
                  dimColor={s.isContextStale === true}
                >
                  {isNarrow
                    ? `${s.context.percentUsed}%`
                    : `${s.context.percentUsed}% · ${formatTokens(s.context.tokensUsed)}`}
                </Text>
              </Box>
            )}
          </Box>
          {s.context ? (
            <Box paddingLeft={2}>{contextBar(s.context, s.isContextStale === true)}</Box>
          ) : (
            <Box paddingLeft={2}>
              <Text size="caption" dimColor>
                上下文暂无读数
              </Text>
            </Box>
          )}
          </Box>
          {expanded === s.id && rowMenu(s)}
          {detailId === s.id && detailCard(s)}
        </Box>
      )
    }

    /** 一行样式：进程已停止的会话、已归档会话。 */
    const compactRow = (s: SessionRow, depth: number, isChild: boolean) => (
      <Box key={`row:${s.id}`} flexDirection="column" marginLeft={depth * 2}>
        <Box
          key={`row-body:${s.id}`}
          flexDirection="row"
          justifyContent="space-between"
          alignItems="center"
          gap={1}
          paddingY="xs"
          paddingX="xs"
          hover={rowHover(s)}
        >
          <Box flexDirection="row" alignItems="center" gap={1} flexShrink={1} minWidth={0}>
            {statusDot(s)}
            {titleArea(s)}
            {!isNarrow && !isChild && s.info?.model !== undefined && (
              <Text size="caption" dimColor wrap="truncate-end">
                {shortModel(s.info.model)}
              </Text>
            )}
          </Box>
          <Box flexDirection="row" gap={1} flexShrink={0} alignItems="center">
            {s.context && (
              <Text size="caption" tabular color={contextColor(s.context)} dimColor>
                {s.context.percentUsed}%
              </Text>
            )}
            <Text size="caption" dimColor>
              {formatAgo(s.lastActivityAt, now)}
            </Text>
            {s.isArchived && (
              <Button
                key={`unarchive:${s.id}`}
                label="↺ 恢复"
                variant="secondary"
                onPress={() => pressUnarchive($, s)}
              />
            )}
            {infoButton(s)}
          </Box>
        </Box>
        {expanded === s.id && rowMenu(s)}
        {detailId === s.id && detailCard(s)}
      </Box>
    )

    // 进程在跑的两行（标题行、项目 · 模型 · 强度和用量条），已停止的一行
    // 卡片里的子会话一行更窄：一行样式不显示模型，把位置留给标题
    const sessionRow = (s: SessionRow, depth = 0, isChild = false) =>
      isLive(s) ? richRow(s, depth) : compactRow(s, depth, isChild)

    // 桌面端：悬停整行时显示浅灰底和「⋯」，和原生侧边栏一样；其他端没有悬停，「⋯」常显
    const canHover = e.surface === 'desktop'
    const rowHover = (s: SessionRow) =>
      canHover ? { scope: `row:${s.id}`, backgroundColor: ROW_HOVER_COLOR } : undefined

    /**
     * 行右侧的「⋯」：一直显示（平时变淡），带内边距让点击区域大一些；点开或收起操作菜单。
     * 不做「悬停才显示」：显示 / 隐藏会让鼠标在行和按钮的悬停范围之间来回切换，按钮一直闪、点不到。
     */
    const infoButton = (s: SessionRow) => (
      <Box key={`more:${s.id}`} paddingX="sm">
        <Button
          key={`info:${s.id}`}
          label="⋯"
          plain
          dimColor={expanded !== s.id}
          onPress={() => update($, expandedAtom, id => (id === s.id ? '' : s.id))}
        />
      </Box>
    )

    /**
     * 标题：平时点一下跳到该会话；改名时原地换成输入框（回车保存，✕ 取消）。
     */
    const titleArea = (s: SessionRow) => {
      if (editing.kind === 'rename-session' && editing.id === s.id) {
        return (
          <Box key={`rename-box:${s.id}`} flexDirection="row" alignItems="center" gap={1} flexGrow={1} flexShrink={1} minWidth={0}>
            <Box flexGrow={1} flexShrink={1} minWidth={0}>
              <Input
                key={`rename:${s.id}`}
                value={editing.text}
                submitLabel="保存"
                autoFocus
                onInput={text => update($, editingAtom, (): Editing => ({ kind: 'rename-session', id: s.id, text }))}
                onSubmit={text => renameSession($, s, text)}
              />
            </Box>
            <Button key={`rename-cancel:${s.id}`} label="✕" plain dimColor onPress={() => update($, editingAtom, () => NOT_EDITING)} />
          </Box>
        )
      }
      return (
        <Box flexShrink={1} minWidth={0}>
          {titleText(s, true)}
        </Box>
      )
    }

    // 菜单里的一项：按钮放在纵向 Box 里撑满整行，整行可点；悬停时整行浅灰底。› 表示还有下一级
    const menuItem = (key: string, label: string, onPress: (press: UiPressArgument) => unknown, hint?: string) => (
      <Box
        key={`item:${key}`}
        flexDirection="column"
        alignItems="stretch"
        paddingY="xs"
        paddingX="sm"
        hover={canHover ? { scope: `item:${key}`, backgroundColor: ROW_HOVER_COLOR } : undefined}
      >
        <Button key={key} label={hint === undefined ? label : `${label}  ${hint}`} plain onPress={onPress} />
      </Box>
    )

    const menuDivider = (key: string) =>
      Svg ? (
        <Svg key={`divider:${key}`} source={MENU_DIVIDER} alt="" height={2} />
      ) : (
        <Text key={`divider:${key}`} dimColor>
          ─
        </Text>
      )

    const closeMenu = () => update($, expandedAtom, () => '')

    /**
     * 点「⋯」在行下方展开的菜单，项目和原生侧边栏的会话菜单对应：
     * 置顶、重命名、移到分区 ›、移到顶层，以及原有的详情。插件面板没有浮层，只能展开在行下方。
     */
    const rowMenu = (s: SessionRow) => {
      const isMoving = editing.kind === 'move' && editing.id === s.id
      const isConfirmingDetach = editing.kind === 'detach' && editing.id === s.id
      const current =
        s.groupId !== undefined && manualSections.some(sec => sec.id === s.groupId) ? s.groupId : UNGROUPED_ID
      const ungrouped = sections.find(sec => sec.kind === 'sessions') ?? sectionsFromRows([]).at(-1)!
      const targets = [...manualSections, ungrouped]
      // app 只允许把本会话、或本会话启动的子会话移到顶层
      const parent = parentOf(s)
      const canDetach = parent !== undefined && (s.isSelf || parent === selfId)
      return (
        <Box key={`menu:${s.id}`} flexDirection="column" alignItems="stretch" marginLeft={2} marginY="xs" paddingY="xs" borderStyle="round">
          {!s.isArchived &&
            menuItem(`pin:${s.id}`, s.isPinned ? '取消置顶' : '置顶', async () => {
              await closeMenu()
              await setPinned($, s, !s.isPinned)
            })}
          {!s.isArchived &&
            menuItem(`rename-open:${s.id}`, '重命名', async () => {
              await closeMenu()
              await update($, editingAtom, (): Editing => ({ kind: 'rename-session', id: s.id, text: s.title }))
            })}
          {!s.isArchived && menuDivider(`a:${s.id}`)}
          {!s.isArchived &&
            menuItem(
              `move-open:${s.id}`,
              '移到分区',
              () => update($, editingAtom, (): Editing => (isMoving ? NOT_EDITING : { kind: 'move', id: s.id })),
              isMoving ? '▾' : '›',
            )}
          {isMoving &&
            targets.map(sec =>
              menuItem(
                `move:${s.id}:${sec.id}`,
                `${sec.id === current ? '✓ ' : '\u3000 '}${sectionLabel(sec)}`,
                async () => {
                  await update($, editingAtom, () => NOT_EDITING)
                  await closeMenu()
                  if (sec.id !== current) await moveToSection($, s, sec)
                },
              ),
            )}
          {canDetach && !s.isArchived && (
            isConfirmingDetach ? (
              <Box key={`detach-confirm-row:${s.id}`} flexDirection="row" gap={1} alignItems="center">
                <Text size="caption" color="warning" wrap="wrap">
                  移到顶层后不能撤回
                </Text>
                <Button key={`detach-confirm:${s.id}`} label="确认" variant="primary" onPress={async () => {
                  await update($, editingAtom, () => NOT_EDITING)
                  await closeMenu()
                  await detachSession($, s)
                }} />
                <Button key={`detach-cancel:${s.id}`} label="取消" plain onPress={() => update($, editingAtom, () => NOT_EDITING)} />
              </Box>
            ) : (
              menuItem(`detach:${s.id}`, '移到顶层', () =>
                update($, editingAtom, (): Editing => ({ kind: 'detach', id: s.id })),
              )
            )
          )}
          {!s.isArchived && menuDivider(`b:${s.id}`)}
          {menuItem(`detail-toggle:${s.id}`, detailId === s.id ? '收起详情' : '详情', async () => {
            await closeMenu()
            await update($, detailAtom, id => (id === s.id ? '' : s.id))
          })}
          {menuItem(`copy:${s.id}`, '复制会话 ID', async press => {
            await $.ui.copy({ text: s.id, surface: press.surface })
            await closeMenu()
          })}
        </Box>
      )
    }

    const field = (label: string, value: string | undefined) =>
      value === undefined || value === '' ? null : (
        <Box key={`field:${label}`} flexDirection="row" gap={2}>
          <Box flexShrink={0}>
            <Text size="caption" dimColor>
              {label}
            </Text>
          </Box>
          <Text size="caption" wrap="wrap">
            {value}
          </Text>
        </Box>
      )

    const statusText = (s: SessionRow) =>
      s.isArchived
        ? '已归档'
        : needsYou(s)
          ? attentionText(statusOf(s)!)
          : isBusy(s)
          ? '工作中'
          : isLive(s)
            ? '空闲（进程运行中）'
            : '已停止'

    /** 菜单里点「详情」后在行下方展开的详情卡片。 */
    const detailCard = (s: SessionRow) => {
      const info = s.info
      const createdAt = formatDateTime(info?.createdAt)
      const age =
        info?.createdAt === undefined ? undefined : formatDuration(now - Date.parse(info.createdAt))
      const parentId = info?.parentSessionId
      const parent = parentId === undefined ? undefined : sessions.find(x => x.id === parentId)
      const pr = prBadge(s)
      const ctx = s.context
      const categories = s.categories ?? []

      return (
        <Box
          key={`detail:${s.id}`}
          flexDirection="column"
          gap={1}
          marginTop={1}
          marginLeft={2}
          paddingX={1}
          borderStyle="round"
          borderColor="claude"
        >
          <Box flexDirection="column">
            {field('状态', statusText(s))}
            {field('模型', shortModel(info?.model))}
            {field('强度', effortLabel(info?.effort))}
            {field('创建', createdAt && age ? `${createdAt} · ${age}前` : createdAt)}
            {field('活动', formatDateTime(s.lastActivityAt))}
            {field('目录', s.cwd)}
            {field('分支', info?.branch ?? s.branch)}
            {field('PR', pr?.text)}
            {field('分区', s.groupName ?? info?.groupName)}
            {field('简称', info?.name)}
            {field('来源', parent ? parent.title : parentId)}
            {field('权限', info?.permissionMode)}
            {field(
              '快速',
              info?.fastMode === undefined ? undefined : (FAST_MODE[info.fastMode] ?? info.fastMode),
            )}
            {field('远程', info?.isRemote === undefined ? undefined : info.isRemote ? '是' : '否')}
          </Box>

          {ctx && (
            <Box flexDirection="column">
              <Text size="caption" dimColor wrap="wrap">
                上下文 {ctx.percentUsed}% · {formatTokens(ctx.tokensUsed)} /{' '}
                {formatTokens(ctx.contextWindow)}
                {ctx.autoCompactsAtPercent === undefined
                  ? ''
                  : ` · ${ctx.autoCompactsAtPercent}% 时自动压缩`}
                {s.isContextStale ? ' · 上次读数' : ''}
              </Text>
              {Svg && categories.length > 0 && (
                <Svg
                  source={stackedBarSvg(categories, ctx.contextWindow)}
                  alt={`上下文构成：${categories.map(c => `${categoryLabel(c.name)} ${formatTokens(c.tokens)}`).join('，')}`}
                />
              )}
              {categories.map((c, index) => (
                <Box
                  key={`category:${s.id}:${c.name}`}
                  flexDirection="row"
                  justifyContent="space-between"
                >
                  <Box flexDirection="row" gap={1}>
                    <Text size="caption" color={categoryColor(index)}>
                      ■
                    </Text>
                    <Text size="caption">{categoryLabel(c.name)}</Text>
                  </Box>
                  <Text size="caption" tabular dimColor>
                    {formatTokens(c.tokens)}
                  </Text>
                </Box>
              ))}
            </Box>
          )}

        </Box>
      )
    }

    const moreButton = (key: string, total: number, shown: number, onPress: () => unknown) =>
      total > shown && (
        <Button
          key={key}
          plain
          label={`再显示 ${Math.min(LIST_PAGE, total - shown)} 个 · 共 ${total}`}
          onPress={onPress}
        />
      )

    const tabs: { id: Tab; label: string; count: number }[] = [
      { id: 'active', label: '活跃', count: active.length },
      { id: 'archived', label: '已归档', count: archived.length },
    ]

    /** 两栏标签：当前栏标题着色加粗，下面一条橙色指示线。 */
    const tabHeader = (
      <Box flexDirection="row">
        {tabs.map(t => {
          const isActive = t.id === tab
          return (
            <Box key={`tab:${t.id}`} flexDirection="column" alignItems="center" flexGrow={1} width="50%">
              <Button key={`tab-button:${t.id}`} plain onPress={() => update($, tabAtom, () => t.id)}>
                <Text
                  size="caption"
                  weight={isActive ? 'semibold' : 'regular'}
                  color={isActive ? 'claude' : undefined}
                  dimColor={!isActive}
                >
                  {t.label}
                </Text>{' '}
                <Text size="caption" tabular dimColor>
                  {t.count}
                </Text>
              </Button>
              {Svg ? (
                <Svg
                  source={isActive ? TAB_LINE_ACTIVE : TAB_LINE}
                  alt={isActive ? `${t.label}（当前）` : t.label}
                  height={2}
                />
              ) : null}
            </Box>
          )
        })}
      </Box>
    )

    const archivedLimit = isSearching ? archived.length : archivedShown
    const searchTail = isSearching ? `匹配「${query.trim()}」的` : ''

    /** 分区改名 / 删除：点分区标题右侧的「⋯」展开；删除要再点一次确认。 */
    const sectionEditor = (sec: SidebarSection) => {
      if (editing.kind !== 'section' || editing.id !== sec.id) return null
      return (
        <Box key={`section-editor:${sec.id}`} flexDirection="column" gap={1} paddingX={1} borderStyle="round" borderColor="claude">
          <Input
            key={`section-name:${sec.id}`}
            label="名称"
            value={editing.text}
            submitLabel="改名"
            onInput={text => update($, editingAtom, () => ({ ...editing, text }))}
            onSubmit={text => renameSection($, sec, text)}
          />
          {editing.isConfirmingDelete ? (
            <Box flexDirection="row" gap={1} alignItems="center">
              <Text size="caption" color="warning" wrap="wrap">
                会话会移回未分组
              </Text>
              <Button key={`section-delete-confirm:${sec.id}`} label="确认删除" variant="primary" onPress={() => deleteSection($, sec)} />
              <Button
                key={`section-delete-cancel:${sec.id}`}
                label="取消"
                plain
                onPress={() => update($, editingAtom, () => ({ ...editing, isConfirmingDelete: false }))}
              />
            </Box>
          ) : (
            <Box flexDirection="row">
              <Button
                key={`section-delete:${sec.id}`}
                label="删除分区"
                variant="secondary"
                onPress={() => update($, editingAtom, () => ({ ...editing, isConfirmingDelete: true }))}
              />
            </Box>
          )}
        </Box>
      )
    }

    /**
     * 分区标题，和原生一样：灰色的名字后面跟折叠箭头，整行可点；折叠时在名字后标出数量。
     * 自建分区右侧有「⋯」管理，一直显示（平时变淡）。
     */
    const sectionHeader = (
      id: string,
      label: string,
      count: number,
      options: { isCollapsed: boolean; menu?: ReturnType<typeof Button> },
    ) => (
      <Box
        key={`header:${id}`}
        flexDirection="row"
        alignItems="center"
        gap={1}
        hover={canHover ? { scope: `header:${id}`, backgroundColor: ROW_HOVER_COLOR } : undefined}
      >
        <Box flexDirection="column" alignItems="stretch" flexGrow={1} flexShrink={1} minWidth={0} paddingY="xs">
          <Button
            key={`toggle:${id}`}
            label={options.isCollapsed ? `${label} ${count}  ▸` : `${label}  ▾`}
            plain
            dimColor
            onPress={() => toggleCollapsed($, id)}
          />
        </Box>
        {options.menu && <Box paddingX="sm">{options.menu}</Box>}
      </Box>
    )

    /** 把排好的树切成一块一块：每个顶层会话连同它的各级子会话是一块。 */
    const toFamilies = (nodes: readonly TreeNode[]) => {
      const families: { root: TreeNode; children: TreeNode[] }[] = []
      for (let i = 0; i < nodes.length; ) {
        let end = i + 1
        while (end < nodes.length && nodes[end]!.depth > nodes[i]!.depth) end++
        families.push({ root: nodes[i]!, children: nodes.slice(i + 1, end) })
        i = end
      }
      return families
    }

    /**
     * 有子会话的顶层会话画成一张浅底圆角卡片：父会话在上，下面整行「▾ N 个子会话」可点折叠，
     * 子会话缩进排在卡片里。搜索时都展开。
     */
    const familyBlock = (root: TreeNode, children: readonly TreeNode[]) => {
      if (children.length === 0) return sessionRow(root.row, 0)
      const foldId = `${FOLD_PREFIX}${root.row.id}`
      const isFolded = !isSearching && collapsed.includes(foldId)
      const count = `${children.length} 个子会话`
      return (
        <Box
          key={`family:${root.row.id}`}
          flexDirection="column"
          borderStyle="round"
          borderColor={canHover ? FAMILY_BORDER : undefined}
          borderDimColor={!canHover}
          backgroundColor={canHover ? FAMILY_BACKGROUND : undefined}
          paddingX="xs"
          paddingY="xs"
        >
          {sessionRow(root.row, 0)}
          <Box
            key={`fold-row:${root.row.id}`}
            flexDirection="column"
            alignItems="stretch"
            paddingY="xs"
            paddingX="sm"
            hover={canHover ? { scope: `fold-row:${root.row.id}`, backgroundColor: ROW_HOVER_COLOR } : undefined}
          >
            <Button
              key={`fold:${root.row.id}`}
              label={isFolded ? `▸  ${count}` : `▾  ${count}`}
              plain
              dimColor
              onPress={() => toggleCollapsed($, foldId)}
            />
          </Box>
          {!isFolded && (
            <Box key={`children:${root.row.id}`} flexDirection="column" marginLeft={2}>
              {children.map(node => sessionRow(node.row, node.depth - 1, true))}
            </Box>
          )}
        </Box>
      )
    }

    /** 一组会话：有子会话的成卡片，按设置分时间段；每次显示 LIST_PAGE 块。 */
    const sessionList = (id: string, chunks: SectionChunk[]) => {
      const limit = isSearching ? Infinity : (sectionShown[id] ?? LIST_PAGE)
      let budget = limit
      const grouped = chunks.map(chunk => ({ ...chunk, families: toFamilies(chunk.nodes) }))
      const total = grouped.reduce((n, chunk) => n + chunk.families.length, 0)
      return (
        <Box key={`list:${id}`} flexDirection="column">
          {grouped.map(chunk => {
            const families = chunk.families.slice(0, Math.max(0, budget))
            budget -= families.length
            if (families.length === 0) return null
            return (
              <Box key={`chunk:${id}:${chunk.bucket ?? 'all'}`} flexDirection="column" gap="xs">
                {chunk.bucket !== undefined && (
                  <Box paddingLeft={2} marginTop={1}>
                    <Text size="caption" dimColor>
                      {BUCKET_LABELS[chunk.bucket]}
                    </Text>
                  </Box>
                )}
                {families.map(family => familyBlock(family.root, family.children))}
              </Box>
            )
          })}
          {moreButton(`more:${id}`, total, limit, () =>
            update($, sectionShownAtom, shown => ({ ...shown, [id]: (shown[id] ?? LIST_PAGE) + LIST_PAGE })),
          )}
        </Box>
      )
    }

    /** 最上面的「进行中」：需要你的在前，工作中的在后，各按最近活动。 */
    const inProgressBlock = () => {
      if (inProgress.length === 0) return null
      const isCollapsed = !isSearching && collapsed.includes(IN_PROGRESS_ID)
      const nodes = buildTree(inProgress, inProgress)
      return (
        <Box key={`section:${IN_PROGRESS_ID}`} flexDirection="column">
          {sectionHeader(IN_PROGRESS_ID, '进行中', inProgress.length, { isCollapsed })}
          {!isCollapsed && sessionList(IN_PROGRESS_ID, [{ nodes }])}
        </Box>
      )
    }

    /** 一个分区：置顶、自建分区或未分组。 */
    const sectionBlock = (sec: SidebarSection) => {
      const rows = placed.get(sec.id) ?? []
      // 搜索时不显示没有命中的分区；平时空的自建分区也显示（只有标题），方便往里移会话
      if (rows.length === 0 && (isSearching || sec.kind !== 'manual')) return null
      const isCollapsed = !isSearching && collapsed.includes(sec.id)
      const isEditing = editing.kind === 'section' && editing.id === sec.id
      const menu =
        sec.kind === 'manual' ? (
          <Button
            key={`section-menu:${sec.id}`}
            label={isEditing ? '▴' : '⋯'}
            plain
            dimColor
            onPress={() =>
              update($, editingAtom, (): Editing =>
                isEditing ? NOT_EDITING : { kind: 'section', id: sec.id, text: sec.name, isConfirmingDelete: false },
              )
            }
          />
        ) : undefined
      return (
        <Box key={`section:${sec.id}`} flexDirection="column">
          {sectionHeader(sec.id, sectionLabel(sec), rows.length, { isCollapsed, menu })}
          {sectionEditor(sec)}
          {!isCollapsed && sessionList(sec.id, layoutSection(rows, sec, rows, now))}
        </Box>
      )
    }

    const newSection =
      editing.kind === 'new-section' ? (
        <Box key="new-section" flexDirection="row" gap={1} alignItems="center">
          <Box flexGrow={1} flexShrink={1} minWidth={0}>
            <Input
              key="new-section-name"
              placeholder="分区名称"
              value={editing.text}
              submitLabel="新建"
              autoFocus
              onInput={text => update($, editingAtom, (): Editing => ({ kind: 'new-section', text }))}
              onSubmit={text => createSection($, text)}
            />
          </Box>
          <Button key="new-section-cancel" label="✕" plain onPress={() => update($, editingAtom, () => NOT_EDITING)} />
        </Box>
      ) : (
        <Box key="new-section" flexDirection="row">
          <Button
            key="new-section-open"
            label="＋ 新建分区"
            plain
            onPress={() => update($, editingAtom, (): Editing => ({ kind: 'new-section', text: '' }))}
          />
        </Box>
      )

    const activeBody = (
      <Box flexDirection="column" gap={1}>
        {inProgressBlock()}
        {sections.map(sectionBlock)}
        {meta.fetchedAt > 0 && active.length === 0 && (
          <Text size="caption" dimColor>
            近 {RECENT_DAYS} 天没有{searchTail}活跃会话
          </Text>
        )}
        {!isSearching && newSection}
      </Box>
    )

    const archivedBody = (
      <Box flexDirection="column">
        {archived.slice(0, archivedLimit).map(s => sessionRow(s))}
        {!isSearching &&
          moreButton('more-archived', archived.length, archivedShown, () =>
            update($, archivedShownAtom, n => n + LIST_PAGE),
          )}
        {meta.fetchedAt > 0 && archived.length === 0 && (
          <Text size="caption" dimColor>
            近 {RECENT_DAYS} 天没有{searchTail}已归档会话
          </Text>
        )}
      </Box>
    )

    return (
      // 顶部留一行空隙：没有它，搜索框的边框会被面板顶边裁掉
      <Box flexDirection="column" gap={1} paddingTop={1}>
        <Box flexDirection="row" gap={1} alignItems="center">
          <Box flexGrow={1} flexShrink={1} minWidth={0}>
            <Input
              key="search"
              placeholder="搜索标题、项目、分支、PR"
              value={query}
              submitLabel="搜索"
              onInput={value => update($, queryAtom, () => value)}
              onSubmit={value => update($, queryAtom, () => value)}
            />
          </Box>
          {isSearching && (
            <Button
              key="clear-search"
              label="✕"
              plain
              onPress={() => update($, queryAtom, () => '')}
            />
          )}
          <Button key="refresh" label="↻" plain onPress={() => refresh($)} />
        </Box>

        {meta.error !== undefined && (
          <Text size="caption" color="error" wrap="wrap">
            刷新失败：{meta.error}
          </Text>
        )}

        {tabHeader}

        {tab === 'archived' ? archivedBody : activeBody}

        <Text size="caption" dimColor wrap="wrap">
          {meta.fetchedAt ? `${formatClock(meta.fetchedAt)} 更新` : '加载中…'} · 近 {RECENT_DAYS} 天
          {meta.note === undefined ? '' : ` · ${meta.note}`}
        </Text>
      </Box>
    )
  })
}
