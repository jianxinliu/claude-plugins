import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

import { contextBarSvg } from '../hooks/board'
import { shortModel, stackedBarSvg } from '../hooks/detail'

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

const NOW = Date.parse('2026-11-26T10:30:00.000Z')
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString()

const OPUS = 'magpie-1.anthropic.claude-opus-5-5[1m]'
const SONNET = 'magpie-1.anthropic.claude-sonnet-5-5'

const LISTED = [
  {
    sessionId: 'local_busy',
    title: '工作中的会话',
    cwd: '/w/ai/lkp',
    isArchived: false,
    isRunning: true,
    lastActivityAt: ago(1),
    link: 'claude://claude.ai/epitaxy/local_busy',
  },
  {
    sessionId: 'local_run',
    title: '进程在跑的空闲会话',
    cwd: '/w/ai/tpa/.claude/worktrees/sharp-nash',
    branch: 'claude/sharp-nash',
    isArchived: false,
    isRunning: true,
    prNumber: 97,
    prState: 'OPEN',
    lastActivityAt: ago(30),
    link: 'claude://claude.ai/epitaxy/local_run',
  },
  {
    sessionId: 'local_idle',
    title: '已停止的会话',
    cwd: '/w/ai/lkp',
    isArchived: false,
    isRunning: false,
    prNumber: 185,
    prState: 'MERGED',
    lastActivityAt: ago(90),
  },
  {
    sessionId: 'local_old',
    title: '已归档会话',
    cwd: '/w/old',
    isArchived: true,
    isRunning: false,
    lastActivityAt: ago(6 * 1440),
  },
  {
    sessionId: 'local_stale',
    title: '三周前的空闲会话',
    cwd: '/w/stale',
    isArchived: false,
    isRunning: false,
    lastActivityAt: ago(21 * 1440),
  },
  {
    sessionId: 'local_ancient',
    title: '一个月前的归档会话',
    cwd: '/w/ancient',
    isArchived: true,
    isRunning: false,
    lastActivityAt: ago(37 * 1440),
  },
]

const SELF = {
  sessionId: 'local_self',
  title: '本会话',
  cwd: '/w',
  isArchived: false,
  isRunning: true,
  lastActivityAt: ago(0),
  createdAt: ago(120),
  model: OPUS,
  effort: 'high',
  permissionMode: 'bypassPermissions',
  fastMode: { state: 'off' },
  isRemote: false,
}

/** get_session 的回答：列表里的字段加上模型、强度、创建时间等。 */
function sessionInfo(id: string): unknown {
  if (id === 'self') return SELF
  const row = LISTED.find(s => s.sessionId === id)
  return {
    ...row,
    model: id === 'local_idle' ? SONNET : OPUS,
    effort: id === 'local_idle' ? 'medium' : 'xhigh',
    createdAt: ago(300),
    parentSessionId: id === 'local_run' ? 'local_busy' : undefined,
    group: id === 'local_run' ? { id: 'g1', name: '评估' } : null,
  }
}

const usage = (tokensUsed: number, percentUsed: number) => ({
  plan: { status: 'not_applicable' },
  context: {
    session: 'x',
    status: 'ok',
    tokensUsed,
    contextWindow: 1_000_000,
    percentUsed,
    autoCompactsAtPercent: 97,
    categories: [
      { name: 'Messages', tokens: Math.round(tokensUsed * 0.6), percent: 1 },
      { name: 'System tools', tokens: Math.round(tokensUsed * 0.4), percent: 1 },
    ],
  },
})

const USAGE: Record<string, [number, number]> = {
  self: [82_327, 8],
  local_busy: [400_000, 40],
  local_run: [850_000, 85],
}

type Call = { tool: string; args: Record<string, unknown> }

function answer(tool: string, args: Record<string, unknown>): unknown {
  switch (tool) {
    case 'list_sessions': {
      const rows = args.include_archived === true ? LISTED : LISTED.filter(s => !s.isArchived)
      return rows.slice(0, Number(args.limit))
    }
    case 'get_session':
      return sessionInfo(String(args.session_id))
    case 'get_usage': {
      const figures = USAGE[String(args.session_id)]
      return figures ? usage(...figures) : { context: { status: 'unavailable' } }
    }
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
  // 改写某个工具的回答
  override?: (tool: string, args: Record<string, unknown>) => unknown
}

// 每次 store.set 的键和值，按发生顺序
type Writes = [string, unknown][]

/** 内存里的 $.store，测试直接读写这个对象；写入按顺序记在 writes 里。 */
function memoryStore(
  on: On,
  initial: Record<string, unknown> = {},
): { store: Record<string, unknown>; writes: Writes } {
  const store = { ...initial }
  const writes: Writes = []
  on('store.get', (_, e) => ({ value: store[e.key] }) as never)
  on('store.set', (_, e) => {
    store[e.key] = JSON.parse(JSON.stringify(e.value))
    writes.push([e.key, store[e.key]])
    return { value: undefined } as never
  })
  on('store.keys', () => ({ value: Object.keys(store) }) as never)
  on('store.delete', (_, e) => {
    delete store[e.key]
    return { value: undefined } as never
  })
  return { store, writes }
}

type Mocked = {
  store: Record<string, unknown>
  writes: Writes
  clock: ReturnType<typeof mock.clock>
}

function mockService(on: On, calls: Call[], setup: Setup = {}): Mocked {
  const clock = mock.clock(on, { now: NOW })
  const { store, writes } = memoryStore(on, setup.store)
  on('mcp.call', (_, e) => {
    calls.push({ tool: e.tool, args: e.args })
    const isOversize =
      e.tool === 'list_sessions' &&
      setup.oversizeAbove !== undefined &&
      Number(e.args.limit) > setup.oversizeAbove
    const value = setup.override?.(e.tool, e.args) ?? answer(e.tool, e.args)
    const text = isOversize ? OVERSIZE : JSON.stringify(value)
    return { value: { content: [{ type: 'text', text }], isError: false } } as never
  })
  on('ui.toast', () => ({ value: undefined }) as never)
  return { store, writes, clock }
}

const texts = async (ui: { findAll: (q: object) => Promise<{ text: string }[]> }) =>
  (await ui.findAll({ type: 'Text' })).map(t => t.text)

test('活跃 / 已归档两栏；活跃里工作中在上、空闲在下，进程在跑的空闲会话保持两行样式', async ($, on) => {
  const calls: Call[] = []
  mockService(on, calls)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })

  const lists = calls.filter(c => c.tool === 'list_sessions').map(c => c.args)
  expect(lists).toEqual([
    { include_archived: false, limit: 100 },
    { include_archived: true, limit: 100 },
  ])

  // 两栏标签，默认在「活跃」：工作中在上，空闲在下
  expect((await ui.find({ key: 'tab-button:active' }))?.text).toBe('活跃 4')
  expect((await ui.find({ key: 'tab-button:archived' }))?.text).toBe('已归档 1')
  const idle = await texts(ui)
  const order = ['工作中', '本会话', '工作中的会话', '空闲', '进程在跑的空闲会话', '已停止的会话']
  expect(order.map(t => idle.indexOf(t))).toEqual([...order.map(t => idle.indexOf(t))].sort((a, b) => a - b))
  expect(order.every(t => idle.includes(t))).toBe(true)

  // 工作中的状态点是会动的 SVG
  const dots = (await ui.findAll({ type: 'Svg' })).filter(s => s.props.alt === '工作中')
  expect(dots.length).toBe(2)
  expect(idle).toContain('w · Opus 5.5 · 1M · 高')

  // 空闲：进程在跑的保持两行样式（项目 · 模型 · 强度、PR、用量条），已停止的一行
  expect(idle).toContain('tpa · Opus 5.5 · 1M · 超高')
  expect(idle).toContain('PR #97 进行中')
  expect(idle).toContain('85% · 850k')
  expect(idle).toContain('Sonnet 5.5')
  expect(idle).toContain('1小时')
  expect(await ui.find({ key: 'row:local_idle' })).toBeDefined()

  // 空闲会话不取用量
  const usageIds = calls.filter(c => c.tool === 'get_usage').map(c => c.args.session_id)
  expect(usageIds.sort()).toEqual(['local_busy', 'local_run', 'self'])

  // 两周前的会话不显示
  expect(idle.some(t => t.includes('三周前'))).toBe(false)
  expect(await ui.find({ key: 'row:local_old' })).toBeUndefined()
  await ui.press({ key: 'tab-button:archived' })
  expect(await ui.find({ key: 'row:local_old' })).toBeDefined()
  expect(await ui.find({ key: 'row:local_self' })).toBeUndefined()
  expect(await ui.find({ key: 'row:local_ancient' })).toBeUndefined()
  await ui.unmount()
})

test('点「⋯」在行下方展开详情和上下文构成，再点收起', async ($, on) => {
  mockService(on, [])

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })

  expect(await ui.find({ key: 'detail:local_run' })).toBeUndefined()
  expect((await ui.find({ key: 'info:local_run' }))?.text).toBe('⋯')
  await ui.press({ key: 'info:local_run' })
  expect(await ui.find({ key: 'detail:local_run' })).toBeDefined()
  expect((await ui.find({ key: 'info:local_run' }))?.text).toBe('▴')

  const all = await texts(ui)
  expect(all).toContain('空闲（进程运行中）')
  expect(all).toContain('超高')
  expect(all.some(t => /^\d{2}-\d{2} \d{2}:\d{2} · 5小时前$/.test(t))).toBe(true)
  expect(all).toContain('/w/ai/tpa/.claude/worktrees/sharp-nash')
  expect(all).toContain('评估')
  // 来源显示父会话的标题
  expect(all).toContain('工作中的会话')
  expect(all.some(t => t.startsWith('上下文 85% · 850k / 1M · 97% 时自动压缩'))).toBe(true)
  expect(all).toContain('消息')
  expect(all).toContain('系统工具')
  const breakdown = (await ui.findAll({ type: 'Svg' })).find(s =>
    String(s.props.alt).startsWith('上下文构成'),
  )
  expect(breakdown).toBeDefined()

  expect(await ui.find({ key: 'copy:local_run' })).toBeDefined()

  // 一次只展开一个：展开本会话时收起前一个；本会话卡片里有权限模式和快速模式
  await ui.press({ key: 'info:local_self' })
  expect(await ui.find({ key: 'detail:local_run' })).toBeUndefined()
  const self = await texts(ui)
  expect(self).toContain('bypassPermissions')
  expect(self).toContain('关')

  await ui.press({ key: 'info:local_self' })
  expect(await ui.find({ key: 'detail:local_self' })).toBeUndefined()
  await ui.unmount()
})

test('点标题用 open 打开会话链接', async ($, on) => {
  mockService(on, [])
  const opened: string[][] = []
  on('process.run', (_, e) => {
    opened.push([...e.argv])
    return { value: { exitCode: 0, stdout: '', stderr: '' } } as never
  })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })
  await ui.press({ key: 'open:local_run' })
  // 列表里没给 link 的会话按 id 拼出链接
  await ui.press({ key: 'open:local_idle' })

  expect(opened).toEqual([
    ['open', 'claude://claude.ai/epitaxy/local_run'],
    ['open', 'claude://claude.ai/epitaxy/local_idle'],
  ])
  await ui.unmount()
})

test('打不开会话时复制链接并提示', async ($, on) => {
  mockService(on, [])
  const copied: string[] = []
  on('process.run', () => ({ value: { exitCode: 1, stdout: '', stderr: 'no handler' } }) as never)
  on('ui.copy', (_, e) => {
    copied.push(e.text)
    return { value: { isCopied: true } } as never
  })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })
  await ui.press({ key: 'open:local_run' })

  expect(copied).toEqual(['claude://claude.ai/epitaxy/local_run'])
  await ui.unmount()
})

test('停止的会话只在缓存里没有时补查详情', async ($, on) => {
  const calls: Call[] = []
  const { store } = mockService(on, calls)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })
  await ui.press({ key: 'refresh' })

  const looked = (id: string) =>
    calls.filter(c => c.tool === 'get_session' && c.args.session_id === id).length
  // 运行中的每次都查，停止的只查一次，两周前的不查
  expect(looked('local_run')).toBe(2)
  expect(looked('local_idle')).toBe(1)
  expect(looked('local_old')).toBe(1)
  expect(looked('local_stale')).toBe(0)
  const cached = store['session-info'] as Record<string, { model?: string }>
  expect(cached.local_idle?.model).toBe(SONNET)
  await ui.unmount()
})

test('只有已归档会话有恢复按钮，点一次即恢复，没有归档入口', async ($, on) => {
  const calls: Call[] = []
  mockService(on, calls)
  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    await ui.press({ key: 'refresh' })
    // 终端画不出 Svg：状态点是文字，用量条退回 Progress
    if (surface === 'terminal') {
          expect(await ui.findAll({ type: 'Svg' })).toEqual([])
      expect((await texts(ui)).some(t => /85% · 850k \/ 1M/.test(t))).toBe(true)
    }

    // 三栏里除了打开、复制、切栏、刷新，只有已归档的恢复按钮
    for (const tab of ['active', 'archived'] as const) {
      await ui.press({ key: `tab-button:${tab}` })
      const keys = (await ui.findAll({ type: 'Button' }))
        .map(b => b.key ?? '')
        .filter(key => !/^(open:|copy:|info:|tab-button:)/.test(key))
      expect(keys.sort()).toEqual(tab === 'archived' ? ['refresh', 'unarchive:local_old'] : ['refresh'])
    }
    await ui.unmount()
  }

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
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
  expect((await texts(ui)).some(t => t.includes('刷新失败'))).toBe(false)
  expect(await texts(ui)).toContain('本会话')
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
  const many = Array.from({ length: 100 }, (_, i) => ({
    sessionId: `local_${i}`,
    title: `会话 ${i}`,
    cwd: '/w',
    isArchived: false,
    isRunning: false,
    lastActivityAt: ago(60),
  }))
  mockService(on, [], {
    override: tool => (tool === 'list_sessions' ? many : undefined),
  })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })

  expect(await ui.find({ type: 'Text', text: /会话较多，只取了最近 100 个/ })).toBeDefined()
  await ui.unmount()
})

test('搜索按标题、项目、分支、PR 过滤，清除后恢复', async ($, on) => {
  mockService(on, [])

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })

  await ui.input({ key: 'search', text: 'TPA', kind: 'change' })
  expect(await ui.find({ key: 'row:local_run' })).toBeDefined()
  expect(await ui.find({ key: 'row:local_self' })).toBeUndefined()

  // 多个词都要命中
  await ui.input({ key: 'search', text: 'lkp #185', kind: 'change' })
  expect(await ui.find({ key: 'row:local_idle' })).toBeDefined()
  expect(await ui.find({ key: 'row:local_busy' })).toBeUndefined()

  // 各栏的数量跟着搜索变
  await ui.input({ key: 'search', text: '/w/old', kind: 'change' })
  expect((await ui.find({ key: 'tab-button:archived' }))?.text).toBe('已归档 1')
  expect((await ui.find({ key: 'tab-button:active' }))?.text).toBe('活跃 0')
  await ui.press({ key: 'tab-button:archived' })
  expect(await ui.find({ key: 'row:local_old' })).toBeDefined()

  // 两周前的会话搜不到
  await ui.input({ key: 'search', text: '三周前', kind: 'change' })
  expect(await ui.find({ type: 'Text', text: /近 14 天没有匹配「三周前」的已归档会话/ })).toBeDefined()

  await ui.press({ key: 'clear-search' })
  expect(await ui.find({ key: 'clear-search' })).toBeUndefined()
  expect((await ui.find({ key: 'tab-button:active' }))?.text).toBe('活跃 4')
  expect(await ui.find({ key: 'row:local_old' })).toBeDefined()
  await ui.unmount()
})

test('窄面板隐藏项目、分支和 PR，只留模型、强度和百分比', async ($, on) => {
  mockService(on, [])

  const ui = await $.ui.mount({
    ...PANE,
    props: { ...PANE.props, bodyColumns: 30 },
    surface: 'desktop',
  })
  await ui.press({ key: 'refresh' })

  const row = await ui.find({ key: 'row:local_run' })
  const rowText = row?.text ?? ''
  expect(rowText).toContain('Opus 5.5 · 1M · 超高')
  expect(rowText.split('状态')[0]).not.toContain('PR #97')
  expect(rowText.split('状态')[0]).not.toContain('tpa · ')
  expect(await texts(ui)).toContain('85%')
  // 已停止的一行不带模型
  const idleRow = (await ui.find({ key: 'row:local_idle' }))?.text ?? ''
  expect(idleRow.split('状态')[0]).not.toContain('Sonnet')
  await ui.unmount()
})

test('读不到新值的会话沿用上次读数，并记进 store', async ($, on) => {
  const { store } = mockService(on, [], {
    store: {
      'context-memo': {
        local_idle: {
          context: { tokensUsed: 400_000, contextWindow: 1_000_000, percentUsed: 40 },
          at: NOW - 3_600_000,
        },
        // 超过两周的记录丢弃
        local_old: {
          context: { tokensUsed: 1, contextWindow: 1_000_000, percentUsed: 1 },
          at: NOW - 20 * 86_400_000,
        },
      },
    },
  })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })

  expect(await texts(ui)).toContain('40%')

  const memo = store['context-memo'] as Record<string, { at: number; context: { percentUsed: number } }>
  expect(Object.keys(memo).sort()).toEqual(['local_busy', 'local_idle', 'local_run', 'local_self'])
  expect(memo.local_run?.context.percentUsed).toBe(85)
  expect(memo.local_run?.at).toBe(NOW)
  expect(memo.local_idle?.context.percentUsed).toBe(40)
  await ui.unmount()
})

test('运行中但这次没取到用量时，显示变淡的上次读数', async ($, on) => {
  mockService(on, [], {
    store: {
      'context-memo': {
        local_run: {
          context: { tokensUsed: 600_000, contextWindow: 1_000_000, percentUsed: 60 },
          at: NOW - 120_000,
        },
      },
    },
    override: (tool, args) =>
      tool === 'get_usage' && args.session_id === 'local_run'
        ? { context: { status: 'unavailable' } }
        : undefined,
  })

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })

  const bar = (await ui.findAll({ type: 'Svg' })).find(s =>
    String(s.props.alt).startsWith('上下文 60%'),
  )
  expect(bar?.props.alt).toBe('上下文 60% · 600k / 1M（上次读数）')
  expect(String(bar?.props.source)).toContain('opacity="0.4"')
  await ui.unmount()
})

test('SVG：用量条随百分比，堆叠条按类别占比', async () => {
  const bar = (percentUsed: number, autoCompactsAtPercent?: number) =>
    contextBarSvg({ tokensUsed: 1, contextWindow: 100, percentUsed, autoCompactsAtPercent })

  expect(bar(50)).toContain('<rect width="500" height="12" rx="6" fill="url(#heat)"/>')
  // 很小的用量也至少画出一个圆点
  expect(bar(1)).toContain('<rect width="12" height="12" rx="6" fill="url(#heat)"/>')
  expect(bar(0)).not.toContain('url(#heat)"/>')
  // 超过 100% 按满格画
  expect(bar(130)).toContain('<rect width="1000" height="12" rx="6" fill="url(#heat)"/>')
  // 过期读数整体变淡
  expect(contextBarSvg({ tokensUsed: 1, contextWindow: 100, percentUsed: 50 }, true)).toContain(
    'opacity="0.4"',
  )
  expect(bar(50)).not.toContain('opacity="0.4"')
  expect(bar(50, 97)).toContain('<rect x="967"')
  expect(bar(50)).not.toContain('<rect x=')

  const stacked = stackedBarSvg(
    [
      { name: 'Messages', tokens: 250 },
      { name: 'Skills', tokens: 100 },
    ],
    1000,
  )
  expect(stacked).toContain('<rect x="0.0" width="250.0" height="14" fill="#5b8def"/>')
  expect(stacked).toContain('<rect x="250.0" width="100.0" height="14" fill="#a77bf3"/>')
})

test('模型名缩写', () => {
  expect(shortModel(OPUS)).toBe('Opus 5.5 · 1M')
  expect(shortModel('claude-haiku-5-5')).toBe('Haiku 5.5')
  expect(shortModel('us.anthropic.claude-fable-5-2-v1:0')).toBe('Fable 5.2')
  expect(shortModel('gpt-x')).toBe('gpt-x')
  expect(shortModel(undefined)).toBeUndefined()
})

/** 启动一个会话：注册命令、打开面板都由测试应答，记下打开了哪些面板。 */
async function startSession($: Parameters<TestBody>[0], on: On): Promise<string[]> {
  const opened: string[] = []
  on('command.register', () => ({ value: { command: 'sessions' } }) as never)
  on('ui.open', (_, e) => {
    opened.push(e.id)
    return { value: { isPlaced: true } } as never
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }) as never)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  return opened
}

/** 另一个会话刷新后留下的共享快照。 */
const snapshot = (fetchedAt: number) => ({
  version: 1,
  fetchedAt,
  rows: [
    { id: 'local_self', title: '本会话', cwd: '/w', isArchived: false, isRunning: true, isSelf: false, lastActivityAt: ago(0) },
    { id: 'local_busy', title: '快照里的会话', cwd: '/w/x', isArchived: false, isRunning: true, isSelf: true, lastActivityAt: ago(1) },
  ],
})

test('会话启动时直接摆出共享快照；快照还新时不调用会话列表', async ($, on) => {
  const calls: Call[] = []
  const { clock } = mockService(on, calls, { store: { snapshot: snapshot(NOW - 10_000) } })
  const opened = await startSession($, on)
  await clock.settle()

  expect(opened).toEqual(['session-board'])
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await texts(ui)).toContain('快照里的会话')
  // 「当前」按本会话的 id 重新标：快照里标的是写快照的那个会话
  expect(await texts(ui)).toContain('当前')
  const selfRow = (await ui.find({ key: 'row:local_self' }))?.text ?? ''
  expect(selfRow).toContain('当前')
  const busyRow = (await ui.find({ key: 'row:local_busy' }))?.text ?? ''
  expect(busyRow.split('状态')[0]).not.toContain('当前')

  await clock.advance(1_000)
  expect(calls.filter(c => c.tool === 'list_sessions')).toEqual([])
  await ui.unmount()
})

test('快照过期而租约在别的会话手里时不刷新，租约过期后接手', async ($, on) => {
  const calls: Call[] = []
  const { clock, store } = mockService(on, calls, {
    store: {
      snapshot: snapshot(NOW - 120_000),
      'refresh-lease': { owner: 'local_other', until: NOW + 20_000 },
    },
  })
  await startSession($, on)
  await clock.advance(1_000)
  expect(calls.filter(c => c.tool === 'list_sessions')).toEqual([])

  // 租约 20 秒到期：之前的检查都不刷新，到期后那次检查由本会话接手，写回快照和租约
  await clock.advance(14_000)
  expect(calls.filter(c => c.tool === 'list_sessions').length).toBe(0)
  await clock.advance(15_000)
  expect(calls.filter(c => c.tool === 'list_sessions').length).toBe(2)
  expect((store['refresh-lease'] as { owner: string }).owner).toBe('local_self')
  const written = store.snapshot as { fetchedAt: number; rows: { id: string; isSelf: boolean }[] }
  // 检查从会话启动时算起每 5 秒一次：第 20 秒那次租约刚好到期
  expect(written.fetchedAt).toBe(NOW + 20_000)
  expect(written.rows.some(r => r.isSelf)).toBe(false)
})

test('用户关掉过面板后，新会话不再自动打开', async ($, on) => {
  const { clock } = mockService(on, [], { store: { 'pane-open': false, snapshot: snapshot(NOW) } })
  const opened = await startSession($, on)
  await clock.settle()
  expect(opened).toEqual([])
})

test('会话上报的状态：需要你排最前并加醒目样式，工作中按上报判断，待回复有标记', async ($, on) => {
  const { clock } = mockService(on, [], {
    store: {
      'status:local_run': { state: 'permission', at: NOW, text: 'Bash' },
      'status:local_busy': { state: 'done', at: NOW - 60_000 },
      // 已停止的会话的上报不算数
      'status:local_idle': { state: 'question', at: NOW },
    },
  })
  await startSession($, on)
  await clock.settle()

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })
  await clock.advance(5_000)

  const all = await texts(ui)
  expect(all.indexOf('需要你')).toBeLessThan(all.indexOf('进程在跑的空闲会话'))
  expect(all.indexOf('进程在跑的空闲会话')).toBeLessThan(all.indexOf('工作中'))
  expect(all).toContain('等你授权 · Bash')
  expect((await ui.findAll({ type: 'Svg' })).some(s => s.props.alt === '需要你')).toBe(true)

  // 1 分钟前有活动的会话上报了「回合结束」：不算工作中，标「待回复」
  const busyRow = (await ui.find({ key: 'row:local_busy' }))?.text ?? ''
  expect(busyRow).toContain('待回复')
  expect(all.indexOf('工作中的会话')).toBeGreaterThan(all.indexOf('空闲'))

  // 已停止的会话即使上报了 question 也不进「需要你」
  expect(all).not.toContain('等你回答问题')
  await ui.unmount()
})

test('本会话上报状态：提问、授权，状态不变时不重复写', async ($, on) => {
  const { clock, writes } = mockService(on, [], { store: { snapshot: snapshot(NOW) } })
  on('tool.call', () => ({ result: { answers: {} } }) as never)
  // AskUserQuestion 直接放行，其余工具都要授权
  on('tool.check', (_, e) => ({ decision: e.tool === 'AskUserQuestion' ? 'allow' : 'ask' }) as never)
  await startSession($, on)
  await clock.settle()

  const states = () =>
    writes.filter(([key]) => key === 'status:local_self').map(([, v]) => (v as { state: string; text?: string }))

  await $.tool.call({ tool: 'AskUserQuestion', questions: [] } as never)
  await clock.settle()
  expect(states().map(s => s.state)).toEqual(['question', 'working'])

  await $.tool.check({ tool: 'Bash', command: 'rm -rf build' } as never)
  await clock.settle()
  expect(states().at(-1)).toMatchObject({ state: 'permission', text: 'Bash' })

  // 状态不变时不重复写
  const count = states().length
  await $.tool.check({ tool: 'Bash', command: 'rm -rf build' } as never)
  await clock.settle()
  expect(states().length).toBe(count)
})
