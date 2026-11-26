import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { BoardMeta, SessionRow } from '../types'
import {
  MCP_SERVER,
  TOOL_GET,
  TOOL_LIST,
  TOOL_UNARCHIVE,
  TOOL_USAGE,
  baseName,
  contextColor,
  formatAgo,
  formatClock,
  formatTokens,
  parseContext,
  parseList,
  payloadOf,
  sortRows,
  toRow,
} from './board'

const PANE = 'session-board'
const PANE_TITLE = '会话'
const REFRESH_MS = 60_000
const FIRST_REFRESH_MS = 2_000
const LIST_LIMIT = 2_000
// 走 $.tool.call 时结果受模型侧输出上限约束（每个会话约 500 字节），只取最近一批
const FALLBACK_LIMIT = 40
const ARCHIVED_PAGE = 30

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

/** 直连 MCP 服务器：拿到完整结果，不经过模型侧的输出上限，也不落盘。 */
async function callDirect(
  $: Engine,
  tool: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  const result = await $.mcp.call(MCP_SERVER, tool, args)
  if (result.isError === true) {
    const text = String(payloadOf({ content: result.content }) ?? '')
    throw new Error(`${tool} 出错：${text.slice(0, 200)}`)
  }
  return payloadOf({ content: result.content })
}

/** 经工具调用：直连不可用时的备用路径。 */
async function callViaTool(
  $: Engine,
  tool: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  const name = `mcp__${MCP_SERVER}__${tool}`
  // 工具名在运行时拼出，参数按各工具 schema 自行组装
  const call = (await $.tool.call({ tool: name, ...args } as never)) as {
    deny?: string
    text?: unknown
    result?: unknown
    isError?: boolean
  }
  if (typeof call.deny === 'string') throw new Error(`${tool} 被拒绝：${call.deny}`)
  if (call.isError === true) {
    throw new Error(`${tool} 出错：${String(call.text ?? '').slice(0, 200)}`)
  }
  return payloadOf(call)
}

type Fetched = { rows: SessionRow[]; note?: string }

async function fetchList($: Engine): Promise<Fetched> {
  try {
    const rows = parseList(
      await callDirect($, TOOL_LIST, { include_archived: true, limit: LIST_LIMIT }),
    )
    return { rows }
  } catch (direct) {
    const reason = direct instanceof Error ? direct.message : String(direct)
    const rows = parseList(
      await callViaTool($, TOOL_LIST, { include_archived: true, limit: FALLBACK_LIMIT }),
    )
    return {
      rows,
      note: `直连会话服务失败（${reason.slice(0, 120)}），只显示最近 ${FALLBACK_LIMIT} 个会话`,
    }
  }
}

/** 直连优先，失败再走工具调用；用于单个会话的小结果。 */
async function callSmall(
  $: Engine,
  tool: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  try {
    return await callDirect($, tool, args)
  } catch {
    return callViaTool($, tool, args)
  }
}

let isRefreshing = false

async function refresh($: Engine): Promise<void> {
  if (isRefreshing) return
  isRefreshing = true
  try {
    const { rows: listed, note } = await fetchList($)
    // list_sessions 不含当前会话，单独补上
    const self = await callSmall($, TOOL_GET, { session_id: 'self' })
      .then(payload => toRow(payload, true))
      .catch(() => undefined)
    const rows = self ? [self, ...listed.filter(s => s.id !== self.id)] : listed

    const withContext = await Promise.all(
      rows.map(async (row): Promise<SessionRow> => {
        if (!row.isRunning || row.isArchived) return row
        const usage = await callSmall($, TOOL_USAGE, {
          session_id: row.isSelf ? 'self' : row.id,
        }).catch(() => undefined)
        const context = parseContext(usage)
        return context ? { ...row, context } : row
      }),
    )

    const fetchedAt = await $.clock.now()
    await update($, sessionsAtom, () => sortRows(withContext))
    await update($, metaAtom, () => ({ fetchedAt, note }))
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err)
    await update($, metaAtom, meta => ({ ...meta, error }))
  } finally {
    isRefreshing = false
  }
}

async function pressUnarchive($: Engine, row: SessionRow): Promise<void> {
  try {
    await callSmall($, TOOL_UNARCHIVE, { session_id: row.id })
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

    const active = sessions.filter(s => !s.isArchived)
    const archived = sessions.filter(s => s.isArchived)
    const running = active.filter(s => s.isRunning)
    const now = meta.fetchedAt

    if (e.props.placement === 'widget') {
      const peak = Math.max(0, ...running.map(s => s.context?.percentUsed ?? 0))
      return (
        <Text>
          运行 {running.length} · 活跃 {active.length} · 最高 {peak}%
        </Text>
      )
    }

    const renderRow = (s: SessionRow) => {
      const dot = s.isSelf ? '◆' : s.isRunning ? '●' : '○'
      const where = [baseName(s.cwd), s.branch].filter(Boolean).join(' · ')
      const pr =
        s.prNumber === undefined ? '' : ` · PR ${s.prNumber}${s.prState ? ` ${s.prState}` : ''}`
      const ago = formatAgo(s.lastActivityAt, now)

      return (
        <Box key={`row:${s.id}`} flexDirection="column" marginBottom={1}>
          <Text wrap="truncate-end" bold={s.isRunning} dimColor={s.isArchived}>
            {dot} {s.title}
            {s.isSelf ? '（当前）' : ''}
          </Text>
          <Text dimColor wrap="truncate-end">
            {where}
            {ago ? ` · ${ago}` : ''}
            {pr}
          </Text>
          {s.context && (
            <Progress
              label="上下文"
              value={s.context.percentUsed}
              max={100}
              valueText={`${formatTokens(s.context.tokensUsed)}/${formatTokens(s.context.contextWindow)} · ${s.context.percentUsed}%`}
              color={contextColor(s.context)}
            />
          )}
          {s.isRunning && !s.isArchived && !s.context && (
            <Text dimColor>上下文：暂无读数</Text>
          )}
          {s.isArchived && (
            <Box flexDirection="row">
              <Button
                key={`unarchive:${s.id}`}
                label="恢复"
                onPress={() => pressUnarchive($, s)}
              />
            </Box>
          )}
        </Box>
      )
    }

    return (
      <Box flexDirection="column">
        <Box flexDirection="row" justifyContent="space-between" marginBottom={1}>
          <Text dimColor>
            {meta.fetchedAt ? `更新于 ${formatClock(meta.fetchedAt)}` : '加载中…'}
          </Text>
          <Button key="refresh" label="刷新" plain onPress={() => refresh($)} />
        </Box>
        {meta.error !== undefined && (
          <Text color="error" wrap="wrap">
            刷新失败：{meta.error}
          </Text>
        )}
        {meta.note !== undefined && (
          <Text color="warning" wrap="wrap">
            {meta.note}
          </Text>
        )}

        <Text bold>
          活跃（运行 {running.length} / {active.length}）
        </Text>
        <Box flexDirection="column" marginTop={1}>
          {active.length === 0 && meta.fetchedAt > 0 && <Text dimColor>没有活跃会话。</Text>}
          {active.map(renderRow)}
        </Box>

        <Button
          key="toggle-archived"
          plain
          label={`${isArchivedOpen ? '▾' : '▸'} 已归档（${archived.length}）`}
          onPress={() => update($, archivedOpenAtom, open => !open)}
        />
        {isArchivedOpen && (
          <Box flexDirection="column" marginTop={1}>
            {archived.slice(0, archivedShown).map(renderRow)}
            {archived.length > archivedShown && (
              <Button
                key="more-archived"
                plain
                label={`再显示 ${Math.min(ARCHIVED_PAGE, archived.length - archivedShown)} 个（共 ${archived.length}）`}
                onPress={() => update($, archivedShownAtom, n => n + ARCHIVED_PAGE)}
              />
            )}
          </Box>
        )}
      </Box>
    )
  })
}
