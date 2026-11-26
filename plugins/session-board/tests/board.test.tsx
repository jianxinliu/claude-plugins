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
    lastActivityAt: '2026-11-20T09:00:00.000Z',
  },
  {
    sessionId: 'local_stale',
    title: '三周前的空闲会话',
    cwd: '/w/stale',
    isArchived: false,
    isRunning: false,
    lastActivityAt: '2026-11-05T09:00:00.000Z',
  },
  {
    sessionId: 'local_ancient',
    title: '一个月前的归档会话',
    cwd: '/w/ancient',
    isArchived: true,
    isRunning: false,
    lastActivityAt: '2026-10-20T09:00:00.000Z',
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

type Call = { tool: string; args: Record<string, unknown> }

/** 会话服务对各工具的回答。 */
function answer(tool: string, args: Record<string, unknown>): unknown {
  switch (tool) {
    case 'list_sessions': {
      const rows = args.include_archived === true ? LISTED : LISTED.filter(s => !s.isArchived)
      return rows.slice(0, Number(args.limit))
    }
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

const OVERSIZE =
  'Error: result (204,380 characters across 5,460 lines) exceeds maximum allowed tokens. Output has been saved to /tmp/x.txt'

type Setup = {
  // list_sessions 的 limit 超过这个数时回答超限提示
  oversizeAbove?: number
}

function mockService(on: On, calls: Call[], setup: Setup = {}) {
  mock.clock(on, { now: NOW })
  on('mcp.call', (_, e) => {
    calls.push({ tool: e.tool, args: e.args })
    const isOversize =
      e.tool === 'list_sessions' &&
      setup.oversizeAbove !== undefined &&
      Number(e.args.limit) > setup.oversizeAbove
    const text = isOversize ? OVERSIZE : JSON.stringify(answer(e.tool, e.args))
    return { value: { content: [{ type: 'text', text }], isError: false } } as never
  })
  on('ui.toast', () => ({ value: undefined }) as never)
}

test('分组显示近两周会话与上下文用量，归档默认折叠', async ($, on) => {
  const calls: Call[] = []
  mockService(on, calls)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })

  // 活跃和全部各取一次，每次最多 100 个
  const lists = calls.filter(c => c.tool === 'list_sessions').map(c => c.args)
  expect(lists).toEqual([
    { include_archived: false, limit: 100 },
    { include_archived: true, limit: 100 },
  ])

  expect(await ui.find({ type: 'Text', text: /^运行中 · 2$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^空闲 · 1$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^本会话$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^当前$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^tpa · claude\/sharp-nash$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^30 分钟前$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^PR #185 已合并$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /8% · 82k \/ 1M/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /85% · 850k \/ 1M/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /刷新失败|只显示最近/ })).toBeUndefined()

  // 空闲会话不取用量
  const usageIds = calls.filter(c => c.tool === 'get_usage').map(c => c.args.session_id)
  expect(usageIds.sort()).toEqual(['local_run', 'self'])

  // 两周前的会话不显示
  expect(await ui.find({ type: 'Text', text: /三周前的空闲会话/ })).toBeUndefined()

  expect(await ui.find({ type: 'Text', text: /^已归档会话$/ })).toBeUndefined()
  expect((await ui.find({ key: 'toggle-archived' }))?.text).toBe('▸ 已归档 · 1')
  await ui.press({ key: 'toggle-archived' })
  expect(await ui.find({ type: 'Text', text: /^已归档会话$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /一个月前的归档会话/ })).toBeUndefined()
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

test('结果超出输出上限时减半重试', async ($, on) => {
  const calls: Call[] = []
  mockService(on, calls, { oversizeAbove: 50 })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })

  const limits = calls.filter(c => c.tool === 'list_sessions').map(c => c.args.limit)
  expect(limits).toEqual([100, 50, 100, 50])
  expect(await ui.find({ type: 'Text', text: /刷新失败/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^本会话$/ })).toBeDefined()
  await ui.unmount()
})

test('减半后仍超限时报出原因', async ($, on) => {
  mockService(on, [], { oversizeAbove: 10 })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })

  expect(await ui.find({ type: 'Text', text: /刷新失败：结果超出输出上限/ })).toBeDefined()
  await ui.unmount()
})

test('取满一批且最旧的仍在两周内时提示被截断', async ($, on) => {
  const calls: Call[] = []
  mock.clock(on, { now: NOW })
  const many = Array.from({ length: 100 }, (_, i) => ({
    sessionId: `local_${i}`,
    title: `会话 ${i}`,
    cwd: '/w',
    isArchived: false,
    isRunning: false,
    lastActivityAt: '2026-11-26T08:00:00.000Z',
  }))
  on('mcp.call', (_, e) => {
    calls.push({ tool: e.tool, args: e.args })
    const value = e.tool === 'list_sessions' ? many : e.tool === 'get_session' ? SELF : {}
    return {
      value: { content: [{ type: 'text', text: JSON.stringify(value) }], isError: false },
    } as never
  })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })

  expect(await ui.find({ type: 'Text', text: /会话较多，只显示最近 100 个/ })).toBeDefined()
  await ui.unmount()
})
