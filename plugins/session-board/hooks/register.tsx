import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderSurface } from 'claude-code'

import type { BoardMeta, ContextUsage, SessionRow } from '../types'
import {
  MCP_SERVER,
  OversizeError,
  TOOL_GET,
  TOOL_LIST,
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

const PANE = 'session-board'
const PANE_TITLE = '会话'
// 共享快照超过这么久才重新拉取
const REFRESH_MS = 60_000
// 每个会话多久看一次共享快照；只读 $.store，不调用会话服务
const TICK_MS = 15_000
const FIRST_TICK_MS = 1_000
// 负责刷新的会话持有租约的时长；过期后由下一个看到快照过期的会话接手
const LEASE_MS = 45_000
const RECENT_DAYS = 14
// list_sessions 的结果受 MCP 输出上限约束（每个会话约 480 字符，约 200 个会超限）。
// 超限时引擎会把全文写进会话的 tool-results 目录，所以每次只取最近一批，超限再减半重试。
const LIST_LIMITS = [100, 50] as const
// 停止的会话每次刷新最多补查这么多个的详情，避免首次打开时一下发上百个请求
const INFO_BATCH = 15
// 空闲、已归档每次显示的条数
const LIST_PAGE = 20
// 面板窄于这个列数时隐藏项目、分支和 PR
const NARROW_COLUMNS = 44
// $.store 的键：各会话最后一次上下文读数；各会话的 get_session 详情
const MEMO_KEY = 'context-memo'
const INFO_KEY = 'session-info'
// $.store 的键：最近一次刷新的结果（各会话共用）、刷新租约、面板是否自动打开
const SNAPSHOT_KEY = 'snapshot'
const LEASE_KEY = 'refresh-lease'
const PANE_OPEN_KEY = 'pane-open'
// 快照格式变了就换版本号，旧快照直接丢弃
const SNAPSHOT_VERSION = 1
// 「工作中」状态点的颜色（Claude 橙）
const WORKING_COLOR = '#d97757'

const sessionsAtom = atom({ plugin: 'session-board', key: 'sessions' } as const, [], {
  shape: 'sessions-4',
})
const metaAtom = atom(
  { plugin: 'session-board', key: 'meta' } as const,
  { fetchedAt: 0 } as BoardMeta,
  { shape: 'meta-2' },
)
const tabAtom = atom({ plugin: 'session-board', key: 'tab' } as const, 'active' as Tab)
// 展开详情的会话；空串表示都收起
const expandedAtom = atom({ plugin: 'session-board', key: 'expanded' } as const, '')
const archivedShownAtom = atom(
  { plugin: 'session-board', key: 'archivedShown' } as const,
  LIST_PAGE,
)
const idleShownAtom = atom({ plugin: 'session-board', key: 'idleShown' } as const, LIST_PAGE)
const queryAtom = atom({ plugin: 'session-board', key: 'query' } as const, '')

type Engine = EngineInterface

async function callService(
  $: Engine,
  tool: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  const result = await $.mcp.call(MCP_SERVER, tool, args)
  if (result.isError === true) {
    const text = result.content
      .map(block => ('text' in block && typeof block.text === 'string' ? block.text : ''))
      .join('')
    throw new Error(`${tool} 出错：${text.slice(0, 200)}`)
  }
  return payloadOf(result.content)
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
 * 补上 get_session 的详情（模型、强度、创建时间等）：运行中的每次都查，
 * 其余缓存里没有的分批补查。悬停卡片拿不到事件，所以要提前取好。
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
  const targets = [
    ...recent.filter(isLive),
    ...recent.filter(r => !isLive(r) && cache[r.id] === undefined).slice(0, INFO_BATCH),
  ]
  await Promise.all(
    targets.map(async row => {
      const info = await callService($, TOOL_GET, sessionArg(row))
        .then(parseInfo)
        .catch(() => undefined)
      if (info) cache[row.id] = info
    }),
  )

  const kept: typeof cache = {}
  for (const row of rows) if (cache[row.id]) kept[row.id] = cache[row.id]!
  await $.store.set(INFO_KEY, kept)
  return rows.map(row => (kept[row.id] ? { ...row, info: kept[row.id] } : row))
}

type Snapshot = { version: number; rows: SessionRow[]; fetchedAt: number; note?: string }

function parseSnapshot(value: unknown): Snapshot | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const snap = value as Partial<Snapshot>
  if (snap.version !== SNAPSHOT_VERSION || !Array.isArray(snap.rows)) return undefined
  if (typeof snap.fetchedAt !== 'number') return undefined
  return snap as Snapshot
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

/** 把共享快照放进本会话的状态；「当前」按本会话的 id 重新标。 */
async function adopt($: Engine, snap: Snapshot): Promise<void> {
  const rows = snap.rows.map(row => ({ ...row, isSelf: row.id === selfId }))
  await update($, sessionsAtom, () => sortRows(rows))
  await update($, metaAtom, () => ({ fetchedAt: snap.fetchedAt, note: snap.note }))
}

/**
 * 每个会话定时调用：快照还新就直接用；过期了且租约空闲（或本来就归自己）才去刷新，
 * 这样同一时刻只有一个会话在调用会话服务。
 */
async function tick($: Engine): Promise<void> {
  const now = await $.clock.now()
  const snap = parseSnapshot(await $.store.get(SNAPSHOT_KEY))
  if (snap === undefined || now - snap.fetchedAt >= REFRESH_MS) {
    const lease = parseLease(await $.store.get(LEASE_KEY))
    if (lease === undefined || lease.until <= now || lease.owner === selfId) {
      await $.store.set(LEASE_KEY, { owner: selfId, until: now + LEASE_MS })
      await refresh($)
      return
    }
  }
  if (snap !== undefined && snap.fetchedAt > (await read($, metaAtom)).fetchedAt) {
    await adopt($, snap)
  }
}

/** 会话启动时：先认出自己、摆上共享快照（立即有内容），再按用户上次的选择决定是否打开面板。 */
async function start($: Engine): Promise<void> {
  const self = toRow(await callService($, TOOL_GET, { session_id: 'self' }).catch(() => undefined), true)
  selfId = self?.id ?? ''
  const snap = parseSnapshot(await $.store.get(SNAPSHOT_KEY))
  if (snap !== undefined) await adopt($, snap)
  if ((await $.store.get(PANE_OPEN_KEY)) !== false) {
    await $.ui.open({ id: PANE, title: PANE_TITLE })
  }
}

let isRefreshing = false

async function refresh($: Engine): Promise<void> {
  if (isRefreshing) return
  isRefreshing = true
  try {
    const now = await $.clock.now()
    // 活跃和已归档分开取：已归档的会话多，混在一起取会挤掉活跃会话
    const active = await listRecent($, false, now)
    const all = await listRecent($, true, now)
    // list_sessions 不含当前会话，单独补上
    const selfPayload = await callService($, TOOL_GET, { session_id: 'self' }).catch(
      () => undefined,
    )
    const self = toRow(selfPayload, true)
    const listed = mergeRows(self ? [self] : [], active.rows, all.rows)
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

    const isCut = active.isCut || all.isCut
    if (self) selfId = self.id
    const snap: Snapshot = {
      version: SNAPSHOT_VERSION,
      // 「当前」因会话而异，不写进共享快照
      rows: applied.rows.map(row => ({ ...row, isSelf: false })),
      fetchedAt: now,
      note: isCut ? `会话较多，只取了最近 ${LIST_LIMITS[0]} 个` : undefined,
    }
    await $.store.set(SNAPSHOT_KEY, snap)
    await adopt($, snap)
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err)
    await update($, metaAtom, meta => ({ ...meta, error }))
  } finally {
    isRefreshing = false
  }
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
  try {
    await callService($, TOOL_UNARCHIVE, { session_id: row.id })
    await $.ui.toast(`已恢复：${row.title}`)
  } catch (err) {
    await $.ui.toast(
      `恢复失败（${row.title}）：${err instanceof Error ? err.message : String(err)}`,
    )
  }
  await refresh($)
}

const FAST_MODE: Record<string, string> = { on: '开', off: '关', cooldown: '冷却中' }
type Tab = 'active' | 'archived'

// 标签下的指示线：当前栏是橙色实线，其余是浅灰细线
const TAB_LINE_ACTIVE =
  '<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="4" viewBox="0 0 1000 4" preserveAspectRatio="none"><rect width="1000" height="4" rx="2" fill="#d97757"/></svg>'
const TAB_LINE =
  '<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="4" viewBox="0 0 1000 4" preserveAspectRatio="none"><rect y="3" width="1000" height="1" fill="#8e8e93" fill-opacity="0.25"/></svg>'

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'sessions',
      description: '打开会话面板',
    })
    void start($)
    $.clock.after(FIRST_TICK_MS, () => void tick($))
    $.clock.every(TICK_MS, () => void tick($))

    return next(e)
  })

  on('command.run', { command: 'sessions' }, async $ => {
    await $.store.set(PANE_OPEN_KEY, true)
    await $.ui.open({ id: PANE, title: PANE_TITLE })
    void tick($)

    return { text: '会话面板已打开。' }
  })

  // 用户手动关掉面板后，之后启动的会话不再自动打开；/sessions 重新打开
  on('ui.close', async ($, e, next) => {
    if (e.id === PANE && e.origin.kind === 'person') await $.store.set(PANE_OPEN_KEY, false)
    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const table = $.ui.resolve(e)
    const { Box, Text, Button, Progress, Input } = table
    // 终端画不出 Svg（元素表里有这个键，但不绘制），退回文字和 Progress
    const Svg = e.surface !== 'terminal' && 'Svg' in table ? table.Svg : undefined
    const sessions = await read($, sessionsAtom)
    const meta = await read($, metaAtom)
    const archivedShown = await read($, archivedShownAtom)
    const idleShown = await read($, idleShownAtom)
    const query = await read($, queryAtom)
    const isSearching = query.trim() !== ''
    const tab = await read($, tabAtom)
    const expanded = await read($, expandedAtom)
    const isNarrow = e.props.bodyColumns < NARROW_COLUMNS

    const now = meta.fetchedAt
    const visible = sessions
      .filter(s => isRecent(s, now, RECENT_DAYS))
      .filter(s => matchesQuery(s, query))
    const working = visible.filter(s => isWorking(s, now))
    // 空闲：进程还在但最近没动静的（保持两行样式）在前，进程已停止的在后
    const idle = visible.filter(s => !s.isArchived && !isWorking(s, now))
    const archived = visible.filter(s => s.isArchived)

    if (e.props.placement === 'widget') {
      const peak = Math.max(0, ...visible.filter(isLive).map(s => s.context?.percentUsed ?? 0))
      return (
        <Text size="caption">
          工作中 {working.length} · 上下文最高 {peak}%
        </Text>
      )
    }

    /** 点标题在 app 里切到该会话。 */
    const titleText = (s: SessionRow, isBold: boolean) => (
      <Button key={`open:${s.id}`} plain onPress={press => openSession($, s, press.surface)}>
        <Text weight={isBold ? 'semibold' : 'regular'} dimColor={s.isArchived} wrap="truncate-end">
          {s.title}
        </Text>
      </Button>
    )

    const statusDot = (s: SessionRow) => {
      if (isWorking(s, now)) {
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

    /** 两行样式：工作中，以及进程还在的空闲会话。 */
    const richRow = (s: SessionRow) => {
      const pr = prBadge(s)
      return (
        <Box key={`row:${s.id}`} flexDirection="column">
          <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap={1}>
            <Box flexDirection="row" alignItems="center" gap={1} flexShrink={1} minWidth={0}>
              {statusDot(s)}
              {titleText(s, true)}
            </Box>
            <Box flexDirection="row" gap={1} flexShrink={0} alignItems="center">
              <Text size="caption" dimColor>
                {s.isSelf ? '当前' : formatAgo(s.lastActivityAt, now)}
              </Text>
              {infoButton(s)}
            </Box>
          </Box>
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
          {expanded === s.id && detailCard(s)}
        </Box>
      )
    }

    /** 一行样式：进程已停止的空闲会话、已归档会话。 */
    const compactRow = (s: SessionRow) => (
      <Box key={`row:${s.id}`} flexDirection="column">
        <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap={1}>
          <Box flexDirection="row" alignItems="center" gap={1} flexShrink={1} minWidth={0}>
            {statusDot(s)}
            {titleText(s, false)}
            {!isNarrow && s.info?.model !== undefined && (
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
        {expanded === s.id && detailCard(s)}
      </Box>
    )

    /** 行右侧的「⋯」：展开或收起该会话的详情。 */
    const infoButton = (s: SessionRow) => (
      <Button
        key={`info:${s.id}`}
        label={expanded === s.id ? '▴' : '⋯'}
        plain
        onPress={() => update($, expandedAtom, id => (id === s.id ? '' : s.id))}
      />
    )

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
        : isWorking(s, now)
          ? '工作中'
          : isLive(s)
            ? '空闲（进程运行中）'
            : '已停止'

    /** 点「⋯」后在行下方展开的详情卡片。 */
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
            {field('分组', info?.groupName)}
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

          <Box flexDirection="row">
            <Button
              key={`copy:${s.id}`}
              label="复制会话 ID"
              variant="secondary"
              onPress={press => $.ui.copy({ text: s.id, surface: press.surface })}
            />
          </Box>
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

    const active = [...working, ...idle]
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

    const sectionTitle = (title: string, count: number, color?: 'claude') => (
      <Box flexDirection="row" gap={1}>
        <Text size="caption" weight="semibold" color={color} dimColor={color === undefined}>
          {title}
        </Text>
        <Text size="caption" tabular dimColor>
          {count}
        </Text>
      </Box>
    )

    const idleRow = (s: SessionRow) => (isLive(s) ? richRow(s) : compactRow(s))
    const idleLimit = isSearching ? idle.length : idleShown
    const archivedLimit = isSearching ? archived.length : archivedShown
    const searchTail = isSearching ? `匹配「${query.trim()}」的` : ''

    const activeBody = (
      <Box flexDirection="column" gap={1}>
        {working.length > 0 && (
          <Box flexDirection="column" gap={1}>
            {sectionTitle('工作中', working.length, 'claude')}
            {working.map(richRow)}
          </Box>
        )}
        {idle.length > 0 && (
          <Box flexDirection="column" gap={1}>
            {sectionTitle('空闲', idle.length)}
            {idle.slice(0, idleLimit).map(idleRow)}
            {!isSearching &&
              moreButton('more-idle', idle.length, idleShown, () =>
                update($, idleShownAtom, n => n + LIST_PAGE),
              )}
          </Box>
        )}
        {meta.fetchedAt > 0 && active.length === 0 && (
          <Text size="caption" dimColor>
            近 {RECENT_DAYS} 天没有{searchTail}活跃会话
          </Text>
        )}
      </Box>
    )

    const archivedBody = (
      <Box flexDirection="column">
        {archived.slice(0, archivedLimit).map(compactRow)}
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
