import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

const PANE = {
  plugin: 'session-board',
  component: 'Pane',
  requestId: 'session-board',
  props: {
    title: '会话',
    isFocused: false,
    bodyColumns: 48,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

const LISTED = [
  {
    sessionId: 'local_run',
    title: '运行中的会话',
    cwd: '/w/ai/tpa/.claude/worktrees/sharp-nash',
    branch: 'claude/sharp-nash',
    isArchived: false,
    isRunning: true,
    lastActivityAt: '2026-11-26T10:00:00.000Z',
  },
  {
    sessionId: 'local_idle',
    title: '空闲会话',
    cwd: '/w/ai/lkp',
    isArchived: false,
    isRunning: false,
    prNumber: 185,
    prState: 'MERGED',
    lastActivityAt: '2026-11-26T09:00:00.000Z',
  },
  {
    sessionId: 'local_old',
    title: '已归档会话',
    cwd: '/w/old',
    isArchived: true,
    isRunning: false,
    lastActivityAt: '2026-11-01T09:00:00.000Z',
  },
]

const SELF = {
  sessionId: 'local_self',
  title: '本会话',
  cwd: '/w',
  isArchived: false,
  isRunning: true,
}

const NOW = Date.parse('2026-11-26T10:30:00.000Z')

const usage = (tokensUsed: number, percentUsed: number) => ({
  plan: { status: 'not_applicable' },
  context: {
    session: 'x',
    status: 'ok',
    tokensUsed,
    contextWindow: 1_000_000,
    percentUsed,
    autoCompactsAtPercent: 97,
  },
})

type Call = { via: 'mcp' | 'tool'; tool: string; args: Record<string, unknown> }

/** 会话管理服务对各工具的回答。 */
function answer(tool: string, args: Record<string, unknown>): unknown {
  switch (tool) {
    case 'list_sessions':
      return LISTED
    case 'get_session':
      return SELF
    case 'get_usage':
      return args.session_id === 'self' ? usage(82_327, 8) : usage(850_000, 85)
    case 'unarchive_session':
      return { unarchived: true }
    default:
      throw new Error(`unexpected tool ${tool}`)
  }
}

type Setup = {
  // false：直连失败，只能走工具调用
  isDirectUp?: boolean
  // 工具调用路径的 list_sessions 回答这段文本，而不是 JSON
  toolListText?: string
}

function mockService(on: On, calls: Call[], setup: Setup = {}) {
  const { isDirectUp = true, toolListText } = setup
  mock.clock(on, { now: NOW })
  on('mcp.call', (_, e) => {
    calls.push({ via: 'mcp', tool: e.tool, args: e.args })
    if (!isDirectUp) throw new Error('server ccd_session_mgmt not connected')
    return {
      value: {
        content: [{ type: 'text', text: JSON.stringify(answer(e.tool, e.args)) }],
        isError: false,
      },
    } as never
  })
  on('tool.call', (_, e) => {
    // tool_use_id 是引擎给每次调用加的，不属于工具参数
    const { tool: name, tool_use_id: _id, ...args } = e as unknown as {
      tool: string
      tool_use_id?: string
    } & Record<string, unknown>
    const tool = name.replace(/^mcp__ccd_session_mgmt__/, '')
    calls.push({ via: 'tool', tool, args })
    if (tool === 'list_sessions' && toolListText !== undefined) {
      return { result: [{ type: 'text', text: toolListText }] } as never
    }
    return {
      result: [{ type: 'text', text: JSON.stringify(answer(tool, args)) }],
    } as never
  })
  on('ui.toast', () => ({ value: undefined }) as never)
}

test('直连拿到完整列表，显示上下文用量，归档默认折叠', async ($, on) => {
  const calls: Call[] = []
  mockService(on, calls)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })

  expect(calls.every(c => c.via === 'mcp')).toBe(true)
  const list = calls.find(c => c.tool === 'list_sessions')
  expect(list?.args).toEqual({ include_archived: true, limit: 2000 })

  expect(await ui.find({ type: 'Text', text: /本会话（当前）/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^tpa · claude\/sharp-nash · 30 分钟前$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^lkp · 1 小时前 · PR 185 MERGED$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^上下文 82k\/1M · 8%$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^上下文 850k\/1M · 85%$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /刷新失败|直连会话服务失败/ })).toBeUndefined()

  // 空闲会话不取用量
  const usageIds = calls.filter(c => c.tool === 'get_usage').map(c => c.args.session_id)
  expect(usageIds.sort()).toEqual(['local_run', 'self'])

  expect(await ui.find({ type: 'Text', text: /已归档会话/ })).toBeUndefined()
  await ui.press({ key: 'toggle-archived' })
  expect(await ui.find({ type: 'Text', text: /已归档会话/ })).toBeDefined()
  await ui.unmount()
})

test('面板里没有归档入口，只有已归档会话有恢复按钮', async ($, on) => {
  mockService(on, [])
  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    await ui.press({ key: 'refresh' })
    // 展开状态在同一测试的多次挂载间保留，只在折叠时点开
    if ((await ui.find({ key: 'unarchive:local_old' })) === undefined) {
      await ui.press({ key: 'toggle-archived' })
    }

    const buttons = await ui.findAll({ type: 'Button' })
    expect(buttons.map(b => b.key).sort()).toEqual([
      'refresh',
      'toggle-archived',
      'unarchive:local_old',
    ])
    expect(buttons.some(b => b.text.includes('归档') && b.key !== 'toggle-archived')).toBe(false)
    await ui.unmount()
  }
})

test('点一次恢复即调用 unarchive_session', async ($, on) => {
  const calls: Call[] = []
  mockService(on, calls)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })
  await ui.press({ key: 'toggle-archived' })
  await ui.press({ key: 'unarchive:local_old' })

  const restored = calls.filter(c => c.tool === 'unarchive_session')
  expect(restored.map(c => c.args.session_id)).toEqual(['local_old'])
  expect(calls.some(c => c.tool === 'archive_session')).toBe(false)
  await ui.unmount()
})

test('直连失败时退回工具调用，只取最近 40 个并提示', async ($, on) => {
  const calls: Call[] = []
  mockService(on, calls, { isDirectUp: false })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })

  const list = calls.find(c => c.via === 'tool' && c.tool === 'list_sessions')
  expect(list?.args).toEqual({ include_archived: true, limit: 40 })
  expect(await ui.find({ type: 'Text', text: /只显示最近 40 个会话/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^上下文 850k\/1M · 85%$/ })).toBeDefined()
  await ui.unmount()
})

test('结果超出输出上限时报出原因，不当成 JSON 解析错误', async ($, on) => {
  mockService(on, [], {
    isDirectUp: false,
    toolListText:
      'Error: result (204,380 characters across 5,460 lines) exceeds maximum allowed tokens. Output has been saved to /tmp/x.txt',
  })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })

  expect(await ui.find({ type: 'Text', text: /刷新失败：结果超出工具输出上限/ })).toBeDefined()
  await ui.unmount()
})
