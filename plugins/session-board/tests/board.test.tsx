import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

import { contextBarSvg } from '../hooks/board'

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
    prNumber: 97,
    prState: 'OPEN',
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
  // $.store 的初始内容
  store?: Record<string, unknown>
}

/** 内存里的 $.store，测试直接读写这个对象。 */
function memoryStore(on: On, initial: Record<string, unknown> = {}): Record<string, unknown> {
  const store = { ...initial }
  on('store.get', (_, e) => ({ value: store[e.key] }) as never)
  on('store.set', (_, e) => {
    store[e.key] = JSON.parse(JSON.stringify(e.value))
    return { value: undefined } as never
  })
  return store
}

function mockService(on: On, calls: Call[], setup: Setup = {}): Record<string, unknown> {
  mock.clock(on, { now: NOW })
  const store = memoryStore(on, setup.store)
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
  return store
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

  expect(await ui.find({ type: 'Text', text: /^运行中 2$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^空闲 1$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^本会话$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^当前 · w$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^tpa · claude\/sharp-nash$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^30分$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^1小时$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^PR #97 进行中$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^8% · 82k$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^85% · 850k$/ })).toBeDefined()
  // 桌面端用 SVG 画用量条
  const bars = await ui.findAll({ type: 'Svg' })
  expect(bars.map(b => b.props.alt).sort()).toEqual([
    '上下文 85% · 850k / 1M',
    '上下文 8% · 82k / 1M',
  ].sort())
  expect(await ui.find({ type: 'Text', text: /刷新失败|只取了最近/ })).toBeUndefined()

  // 空闲会话不取用量
  const usageIds = calls.filter(c => c.tool === 'get_usage').map(c => c.args.session_id)
  expect(usageIds.sort()).toEqual(['local_run', 'self'])

  // 两周前的会话不显示
  expect(await ui.find({ type: 'Text', text: /三周前的空闲会话/ })).toBeUndefined()

  expect(await ui.find({ type: 'Text', text: /^已归档会话$/ })).toBeUndefined()
  expect((await ui.find({ key: 'toggle-archived' }))?.text).toBe('▸ 已归档 1')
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

    // 终端没有 Svg，用量条退回 Progress
    if (surface === 'terminal') {
      expect(await ui.findAll({ type: 'Svg' })).toEqual([])
      expect(await ui.find({ type: 'Text', text: /85% · 850k \/ 1M/ })).toBeDefined()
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
  const button = await ui.find({ key: 'unarchive:local_old' })
  expect(button?.text).toBe('↺ 恢复')
  expect(button?.props.plain).toBeUndefined()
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
  mock.store(on)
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

  expect(await ui.find({ type: 'Text', text: /会话较多，只取了最近 100 个/ })).toBeDefined()
  await ui.unmount()
})

test('搜索按标题、项目、分支过滤，清除后恢复', async ($, on) => {
  mockService(on, [])

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })

  await ui.input({ key: 'search', text: 'TPA', kind: 'change' })
  expect(await ui.find({ type: 'Text', text: /^运行中的会话$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^本会话$/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^空闲会话$/ })).toBeUndefined()

  // 多个词都要命中
  await ui.input({ key: 'search', text: 'lkp #185', kind: 'change' })
  expect(await ui.find({ type: 'Text', text: /^空闲会话$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^运行中的会话$/ })).toBeUndefined()

  // 搜索时已归档的命中直接展开
  await ui.input({ key: 'search', text: '/w/old', kind: 'change' })
  expect(await ui.find({ type: 'Text', text: /^已归档会话$/ })).toBeDefined()

  // 两周前的会话搜不到
  await ui.input({ key: 'search', text: '三周前', kind: 'change' })
  expect(await ui.find({ type: 'Text', text: /没有匹配「三周前」的会话/ })).toBeDefined()

  await ui.press({ key: 'clear-search' })
  expect(await ui.find({ key: 'clear-search' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^本会话$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^已归档会话$/ })).toBeUndefined()
  await ui.unmount()
})

test('用量条 SVG：填充宽度随百分比，自动压缩处有刻度', async () => {
  const bar = (percentUsed: number, autoCompactsAtPercent?: number) =>
    contextBarSvg({ tokensUsed: 1, contextWindow: 100, percentUsed, autoCompactsAtPercent })

  expect(bar(50)).toContain('<rect width="500" height="12" rx="6" fill="url(#heat)"/>')
  // 很小的用量也至少画出一个圆点
  expect(bar(1)).toContain('<rect width="12" height="12" rx="6" fill="url(#heat)"/>')
  expect(bar(0)).not.toContain('url(#heat)"/>')
  // 超过 100% 按满格画
  expect(bar(130)).toContain('<rect width="1000" height="12" rx="6" fill="url(#heat)"/>')
  // 过期读数整体变淡
  expect(contextBarSvg({ tokensUsed: 1, contextWindow: 100, percentUsed: 50 }, true)).toContain('opacity="0.4"')
  expect(bar(50)).not.toContain('opacity="0.4"')
  expect(bar(50, 97)).toContain('<rect x="967"')
  expect(bar(50)).not.toContain('<rect x=')
})

test('窄面板只显示标题和百分比，隐藏项目、分支和 PR', async ($, on) => {
  mockService(on, [])

  const ui = await $.ui.mount({
    ...PANE,
    props: { ...PANE.props, bodyColumns: 30 },
    surface: 'desktop',
  })
  await ui.press({ key: 'refresh' })

  expect(await ui.find({ type: 'Text', text: /^tpa$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /sharp-nash/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /PR #97/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^85%$/ })).toBeDefined()
  // 空闲行不带项目名
  expect(await ui.find({ type: 'Text', text: /^lkp$/ })).toBeUndefined()
  await ui.unmount()
})

test('读不到新值的会话沿用上次读数，并记进 store', async ($, on) => {
  const seeded = {
    'context-memo': {
      local_idle: {
        context: { tokensUsed: 400_000, contextWindow: 1_000_000, percentUsed: 40 },
        at: NOW - 3_600_000,
      },
      // 超过两周的记录丢弃
      local_run: {
        context: { tokensUsed: 1, contextWindow: 1_000_000, percentUsed: 1 },
        at: NOW - 20 * 86_400_000,
      },
    },
  }
  const store = mockService(on, [], { store: seeded })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })

  // 空闲会话显示上次的 40%
  expect(await ui.find({ type: 'Text', text: /^40%$/ })).toBeDefined()

  const memo = store['context-memo'] as Record<string, { at: number; context: { percentUsed: number } }>
  expect(Object.keys(memo).sort()).toEqual(['local_idle', 'local_run', 'local_self'])
  // 运行中的会话用本次新读数覆盖
  expect(memo.local_run?.context.percentUsed).toBe(85)
  expect(memo.local_run?.at).toBe(NOW)
  expect(memo.local_idle?.context.percentUsed).toBe(40)
  await ui.unmount()
})

test('运行中但这次没取到用量时，显示变淡的上次读数', async ($, on) => {
  mock.clock(on, { now: NOW })
  mock.store(on, {
    'context-memo': {
      local_run: {
        context: { tokensUsed: 600_000, contextWindow: 1_000_000, percentUsed: 60 },
        at: NOW - 120_000,
      },
    },
  })
  on('mcp.call', (_, e) => {
    const value =
      e.tool === 'list_sessions'
        ? LISTED.filter(s => s.sessionId === 'local_run')
        : e.tool === 'get_session'
          ? SELF
          : { context: { status: 'unavailable' } }
    return {
      value: { content: [{ type: 'text', text: JSON.stringify(value) }], isError: false },
    } as never
  })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })

  const bar = await ui.find({ type: 'Svg' })
  expect(bar?.props.alt).toBe('上下文 60% · 600k / 1M（上次读数）')
  expect(String(bar?.props.source)).toContain('opacity="0.4"')
  expect(await ui.find({ type: 'Text', text: /上下文暂无读数/ })).toBeDefined()
  await ui.unmount()
})
