import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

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

const PANE = 'session-board'
const PANE_TITLE = '会话'
const REFRESH_MS = 60_000
const FIRST_REFRESH_MS = 2_000
const RECENT_DAYS = 14
// list_sessions 的结果受 MCP 输出上限约束（每个会话约 480 字符，约 200 个会超限）。
// 超限时引擎会把全文写进会话的 tool-results 目录，所以每次只取最近一批，超限再减半重试。
const LIST_LIMITS = [100, 50] as const
// 空闲、已归档每次展开的条数
const LIST_PAGE = 8
// 面板窄于这个列数时只显示标题，隐藏项目和分支
const NARROW_COLUMNS = 44
// $.store 里记各会话最后一次上下文读数的键
const MEMO_KEY = 'context-memo'

const sessionsAtom = atom({ plugin: 'session-board', key: 'sessions' } as const, [], {
  shape: 'sessions-1',
})
const metaAtom = atom(
  { plugin: 'session-board', key: 'meta' } as const,
  { fetchedAt: 0 } as BoardMeta,
  { shape: 'meta-2' },
)
const archivedOpenAtom = atom(
  { plugin: 'session-board', key: 'archivedOpen' } as const,
  false,
)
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
    const self = await callService($, TOOL_GET, { session_id: 'self' })
      .then(payload => toRow(payload, true))
      .catch(() => undefined)
    const rows = mergeRows(self ? [self] : [], active.rows, all.rows)

    const withContext = await Promise.all(
      rows.map(async (row): Promise<SessionRow> => {
        if (!row.isRunning || row.isArchived) return row
        const usage = await callService($, TOOL_USAGE, {
          session_id: row.isSelf ? 'self' : row.id,
        }).catch(() => undefined)
        const context = parseContext(usage)
        return context ? { ...row, context } : row
      }),
    )

    // 读不到新值的会话（空闲、启动中）沿用上次的读数
    const memo = parseMemo(await $.store.get(MEMO_KEY))
    const applied = applyMemo(withContext, memo, now, RECENT_DAYS)
    await $.store.set(MEMO_KEY, applied.memo)

    const isCut = active.isCut || all.isCut
    await update($, sessionsAtom, () => sortRows(applied.rows))
    await update($, metaAtom, () => ({
      fetchedAt: now,
      note: isCut ? `会话较多，只取了最近 ${LIST_LIMITS[0]} 个` : undefined,
    }))
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err)
    await update($, metaAtom, meta => ({ ...meta, error }))
  } finally {
    isRefreshing = false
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

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'sessions',
      description: '打开会话面板',
    })
    void $.ui.open({ id: PANE, title: PANE_TITLE })
    $.clock.after(FIRST_REFRESH_MS, () => void refresh($))
    $.clock.every(REFRESH_MS, () => void refresh($))

    return next(e)
  })

  on('command.run', { command: 'sessions' }, async $ => {
    await $.ui.open({ id: PANE, title: PANE_TITLE })
    void refresh($)

    return { text: '会话面板已打开。' }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const table = $.ui.resolve(e)
    const { Box, Text, Button, Progress, Input } = table
    // 终端画不出 Svg（元素表里有这个键，但不绘制），用量条退回 Progress
    const Svg = e.surface !== 'terminal' && 'Svg' in table ? table.Svg : undefined
    const sessions = await read($, sessionsAtom)
    const meta = await read($, metaAtom)
    const archivedShown = await read($, archivedShownAtom)
    const idleShown = await read($, idleShownAtom)
    const query = await read($, queryAtom)
    const isSearching = query.trim() !== ''
    // 搜索时已归档的命中也直接展开
    const isArchivedOpen = isSearching || (await read($, archivedOpenAtom))
    const isNarrow = e.props.bodyColumns < NARROW_COLUMNS

    const now = meta.fetchedAt
    const recent = sessions.filter(s => isRecent(s, now, RECENT_DAYS))
    const visible = recent.filter(s => matchesQuery(s, query))
    const running = visible.filter(s => !s.isArchived && s.isRunning)
    const idle = visible.filter(s => !s.isArchived && !s.isRunning)
    const archived = visible.filter(s => s.isArchived)

    if (e.props.placement === 'widget') {
      const peak = Math.max(0, ...running.map(s => s.context?.percentUsed ?? 0))
      return (
        <Text size="caption">
          运行 {running.length} · 上下文最高 {peak}%
        </Text>
      )
    }

    const where = (s: SessionRow) =>
      isNarrow ? baseName(s.cwd) : [baseName(s.cwd), s.branch].filter(Boolean).join(' · ')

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

    /** 运行中：标题行、项目与用量行、细用量条。 */
    const runningRow = (s: SessionRow) => {
      const pr = prBadge(s)
      return (
        <Box key={`row:${s.id}`} flexDirection="column">
          <Box flexDirection="row" justifyContent="space-between" gap={1}>
            <Box flexDirection="row" gap={1} flexShrink={1}>
              <Text color={s.isSelf ? 'claude' : 'success'}>●</Text>
              <Text weight="semibold" wrap="truncate-end">
                {s.title}
              </Text>
            </Box>
            <Box flexShrink={0}>
              <Text size="caption" dimColor>
                {formatAgo(s.lastActivityAt, now)}
              </Text>
            </Box>
          </Box>
          <Box flexDirection="row" justifyContent="space-between" gap={1} paddingLeft={2}>
            <Box flexDirection="row" gap={1} flexShrink={1}>
              <Text size="caption" dimColor wrap="truncate-end">
                {s.isSelf ? `当前 · ${where(s)}` : where(s)}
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
          {s.context && (
            <Box paddingLeft={2}>{contextBar(s.context, s.isContextStale === true)}</Box>
          )}
          {!s.context && (
            <Box paddingLeft={2}>
              <Text size="caption" dimColor>
                上下文暂无读数
              </Text>
            </Box>
          )}
        </Box>
      )
    }

    /** 空闲、已归档：一行。 */
    const compactRow = (s: SessionRow) => (
      <Box
        key={`row:${s.id}`}
        flexDirection="row"
        justifyContent="space-between"
        gap={1}
        hover={{ backgroundColor: 'promptBorder' }}
      >
        <Box flexDirection="row" gap={1} flexShrink={1}>
          <Text color={s.isArchived ? 'inactive' : 'subtle'}>○</Text>
          <Text dimColor={s.isArchived} wrap="truncate-end">
            {s.title}
          </Text>
          {!isNarrow && (
            <Text size="caption" dimColor wrap="truncate-end">
              {baseName(s.cwd)}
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
        </Box>
      </Box>
    )

    const sectionTitle = (title: string, count: number) => (
      <Text size="caption" weight="semibold" dimColor>
        {title} {count}
      </Text>
    )

    const moreButton = (key: string, total: number, shown: number, onPress: () => unknown) =>
      total > shown && (
        <Button
          key={key}
          plain
          label={`再显示 ${Math.min(LIST_PAGE, total - shown)} 个 · 共 ${total}`}
          onPress={onPress}
        />
      )

    const idleLimit = isSearching ? idle.length : idleShown
    const archivedLimit = isSearching ? archived.length : archivedShown

    return (
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="row" gap={1} alignItems="center">
          <Box flexGrow={1} flexShrink={1}>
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
        {meta.note !== undefined && (
          <Text size="caption" color="warning" wrap="wrap">
            {meta.note}
          </Text>
        )}

        {running.length > 0 && (
          <Box flexDirection="column" gap={1}>
            {sectionTitle('运行中', running.length)}
            {running.map(runningRow)}
          </Box>
        )}
        {idle.length > 0 && (
          <Box flexDirection="column">
            {sectionTitle('空闲', idle.length)}
            {idle.slice(0, idleLimit).map(compactRow)}
            {!isSearching &&
              moreButton('more-idle', idle.length, idleShown, () =>
                update($, idleShownAtom, n => n + LIST_PAGE),
              )}
          </Box>
        )}
        {meta.fetchedAt > 0 && !isSearching && running.length + idle.length === 0 && (
          <Text size="caption" dimColor>
            近 {RECENT_DAYS} 天没有活跃会话。
          </Text>
        )}
        {isSearching && visible.length === 0 && (
          <Text size="caption" dimColor>
            没有匹配「{query.trim()}」的会话。
          </Text>
        )}

        <Box flexDirection="column">
          <Button
            key="toggle-archived"
            plain
            label={`${isArchivedOpen ? '▾' : '▸'} 已归档 ${archived.length}`}
            onPress={() => update($, archivedOpenAtom, open => !open)}
          />
          {isArchivedOpen && archived.slice(0, archivedLimit).map(compactRow)}
          {isArchivedOpen &&
            !isSearching &&
            moreButton('more-archived', archived.length, archivedShown, () =>
              update($, archivedShownAtom, n => n + LIST_PAGE),
            )}
        </Box>

        <Text size="caption" dimColor>
          {meta.fetchedAt ? `${formatClock(meta.fetchedAt)} 更新 · ` : '加载中… · '}近 {RECENT_DAYS} 天
        </Text>
      </Box>
    )
  })
}
