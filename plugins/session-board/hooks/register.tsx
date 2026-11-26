import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { BoardMeta, SessionRow } from '../types'
import {
  MCP_SERVER,
  OversizeError,
  TOOL_GET,
  TOOL_LIST,
  TOOL_UNARCHIVE,
  TOOL_USAGE,
  baseName,
  contextColor,
  formatAgo,
  formatClock,
  formatTokens,
  isRecent,
  mergeRows,
  parseContext,
  parseList,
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
const ARCHIVED_PAGE = 20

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
  ARCHIVED_PAGE,
)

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

    const isCut = active.isCut || all.isCut
    await update($, sessionsAtom, () => sortRows(withContext))
    await update($, metaAtom, () => ({
      fetchedAt: now,
      note: isCut ? `近 ${RECENT_DAYS} 天的会话较多，只显示最近 ${LIST_LIMITS[0]} 个` : undefined,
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
    const { Box, Text, Button, Progress } = $.ui.resolve(e)
    const sessions = await read($, sessionsAtom)
    const meta = await read($, metaAtom)
    const isArchivedOpen = await read($, archivedOpenAtom)
    const archivedShown = await read($, archivedShownAtom)

    const now = meta.fetchedAt
    const visible = sessions.filter(s => isRecent(s, now, RECENT_DAYS))
    const running = visible.filter(s => !s.isArchived && s.isRunning)
    const idle = visible.filter(s => !s.isArchived && !s.isRunning)
    const archived = visible.filter(s => s.isArchived)

    if (e.props.placement === 'widget') {
      const peak = Math.max(0, ...running.map(s => s.context?.percentUsed ?? 0))
      return (
        <Text size="caption">
          运行 {running.length} · 空闲 {idle.length} · 上下文最高 {peak}%
        </Text>
      )
    }

    const sectionTitle = (title: string, count: number) => (
      <Text size="caption" weight="semibold" dimColor>
        {title} · {count}
      </Text>
    )

    const card = (s: SessionRow) => {
      const where = [baseName(s.cwd), s.branch].filter(Boolean).join(' · ')
      const pr = prBadge(s)
      const ago = formatAgo(s.lastActivityAt, now)
      const dotColor = s.isArchived ? 'inactive' : s.isRunning ? 'success' : 'subtle'

      return (
        <Box
          key={`row:${s.id}`}
          flexDirection="column"
          borderStyle="round"
          borderColor={s.isSelf ? 'claude' : 'subtle'}
          paddingX={1}
          hover={{ borderColor: 'suggestion' }}
        >
          <Box flexDirection="row" justifyContent="space-between" gap={1}>
            <Box flexDirection="row" gap={1} flexShrink={1}>
              <Text color={dotColor}>●</Text>
              <Text
                weight={s.isRunning ? 'semibold' : 'regular'}
                dimColor={s.isArchived}
                wrap="truncate-end"
              >
                {s.title}
              </Text>
              {s.isSelf && (
                <Text size="caption" color="claude">
                  当前
                </Text>
              )}
            </Box>
            <Text size="caption" dimColor>
              {ago}
            </Text>
          </Box>
          <Box flexDirection="row" justifyContent="space-between" gap={1}>
            <Box flexDirection="row" gap={1} flexShrink={1}>
              <Text size="caption" dimColor wrap="truncate-end">
                {where}
              </Text>
              {pr && (
                <Text size="caption" color={pr.color}>
                  {pr.text}
                </Text>
              )}
            </Box>
            {s.isArchived && (
              <Button
                key={`unarchive:${s.id}`}
                label="恢复"
                plain
                onPress={() => pressUnarchive($, s)}
              />
            )}
          </Box>
          {s.context && (
            <Progress
              label="上下文"
              value={s.context.percentUsed}
              max={100}
              valueText={`${s.context.percentUsed}% · ${formatTokens(s.context.tokensUsed)} / ${formatTokens(s.context.contextWindow)}`}
              color={contextColor(s.context)}
            />
          )}
          {s.isRunning && !s.isArchived && !s.context && (
            <Text size="caption" dimColor>
              上下文暂无读数
            </Text>
          )}
        </Box>
      )
    }

    return (
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="row" justifyContent="space-between" alignItems="center">
          <Box flexDirection="row" gap={2}>
            <Text size="caption" weight="semibold" color="success">
              ● 运行 {running.length}
            </Text>
            <Text size="caption" weight="semibold" dimColor>
              ○ 空闲 {idle.length}
            </Text>
          </Box>
          <Box flexDirection="row" gap={1} alignItems="center">
            <Text size="caption" dimColor>
              {meta.fetchedAt ? `${formatClock(meta.fetchedAt)} 更新` : '加载中…'}
            </Text>
            <Button key="refresh" label="↻ 刷新" plain onPress={() => refresh($)} />
          </Box>
        </Box>

        {meta.error !== undefined && (
          <Box borderStyle="round" borderColor="error" paddingX={1}>
            <Text size="caption" color="error" wrap="wrap">
              刷新失败：{meta.error}
            </Text>
          </Box>
        )}
        {meta.note !== undefined && (
          <Text size="caption" color="warning" wrap="wrap">
            {meta.note}
          </Text>
        )}

        {running.length > 0 && (
          <Box flexDirection="column" gap={1}>
            {sectionTitle('运行中', running.length)}
            {running.map(card)}
          </Box>
        )}
        {idle.length > 0 && (
          <Box flexDirection="column" gap={1}>
            {sectionTitle('空闲', idle.length)}
            {idle.map(card)}
          </Box>
        )}
        {meta.fetchedAt > 0 && running.length + idle.length === 0 && (
          <Text size="caption" dimColor>
            近 {RECENT_DAYS} 天没有活跃会话。
          </Text>
        )}

        <Box flexDirection="column" gap={1}>
          <Button
            key="toggle-archived"
            plain
            label={`${isArchivedOpen ? '▾' : '▸'} 已归档 · ${archived.length}`}
            onPress={() => update($, archivedOpenAtom, open => !open)}
          />
          {isArchivedOpen && archived.slice(0, archivedShown).map(card)}
          {isArchivedOpen && archived.length > archivedShown && (
            <Button
              key="more-archived"
              plain
              label={`再显示 ${Math.min(ARCHIVED_PAGE, archived.length - archivedShown)} 个`}
              onPress={() => update($, archivedShownAtom, n => n + ARCHIVED_PAGE)}
            />
          )}
        </Box>

        <Text size="caption" dimColor>
          只显示近 {RECENT_DAYS} 天有活动的会话
        </Text>
      </Box>
    )
  })
}
