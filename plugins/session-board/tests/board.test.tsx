import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

import { contextBarSvg } from '../hooks/board'
import { shortModel, stackedBarSvg } from '../hooks/detail'
import { buildTree, placeInSections, sortInSection, timeBucket } from '../hooks/sidebar'
import type { SessionRow, SidebarSection } from '../types'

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
    group: null,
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
    // 由 local_busy 启动、自己放在「评估」分区：跟着父会话显示
    startedBy: 'local_busy',
    group: { id: 'g1', name: '评估' },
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
    pinned: true,
  },
  {
    sessionId: 'local_yday',
    title: '昨天的会话',
    cwd: '/w/ai/lkp',
    isArchived: false,
    isRunning: false,
    lastActivityAt: ago(1440),
    group: null,
  },
  {
    sessionId: 'local_grouped',
    title: '分区里的会话',
    cwd: '/w/ai/lkp',
    isArchived: false,
    isRunning: false,
    lastActivityAt: ago(2 * 1440),
    group: { id: 'g1', name: '评估' },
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
function sessionInfo(listed: Listed[], id: string): unknown {
  if (id === 'self') return SELF
  const row = listed.find(s => s.sessionId === id)
  return {
    ...row,
    model: id === 'local_idle' ? SONNET : OPUS,
    effort: id === 'local_idle' ? 'medium' : 'xhigh',
    createdAt: ago(300),
    parentSessionId: id === 'local_run' ? 'local_busy' : undefined,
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

type Call = { server?: string; tool: string; args: Record<string, unknown> }

/** list_sections 的回答：置顶、定时任务、两个自建分区（一个空的）、未分组（按日期）。 */
const SECTIONS = [
  { id: 'pinned', kind: 'pinned', name: '', order: 0, group_by: 'none', sort_by: 'recency', ascending: false, shown: true },
  { id: 'routines', kind: 'routines', name: '', order: 1, group_by: 'none', sort_by: 'recency', ascending: false, shown: false },
  { id: 'g1', kind: 'manual', name: '评估', order: 2, group_by: 'none', sort_by: 'recency', ascending: false, shown: true },
  { id: 'g2', kind: 'manual', name: '空分区', order: 3, group_by: 'none', sort_by: 'recency', ascending: false, shown: true },
  { id: 'sessions', kind: 'sessions', name: '', order: 4, group_by: 'date', sort_by: 'recency', ascending: false, shown: true },
]

type Listed = (typeof LISTED)[number] & { group?: { id: string; name: string } | null; pinned?: boolean }

/** 模拟的 app：改名、置顶、移动、分区增删改都记在这份状态里，之后的列表反映出改动。 */
type AppState = { listed: Listed[]; sections: (typeof SECTIONS)[number][] }

const appState = (): AppState => JSON.parse(JSON.stringify({ listed: LISTED, sections: SECTIONS }))

function answer(app: AppState, tool: string, args: Record<string, unknown>): unknown {
  const target = (id: unknown) => app.listed.find(s => s.sessionId === id)
  const sectionName = (id: string) => app.sections.find(sec => sec.id === id)?.name ?? ''
  switch (tool) {
    case 'list_sessions': {
      const rows = args.include_archived === true ? app.listed : app.listed.filter(s => !s.isArchived)
      return rows.slice(0, Number(args.limit))
    }
    case 'get_session':
      return sessionInfo(app.listed, String(args.session_id))
    case 'get_usage': {
      const figures = USAGE[String(args.session_id)]
      return figures ? usage(...figures) : { context: { status: 'unavailable' } }
    }
    case 'unarchive_session':
      return { unarchived: true }
    case 'list_sections':
      return app.sections
    case 'set_session_title': {
      const row = target(args.session_id)
      if (row) row.title = String(args.title)
      return { ok: true }
    }
    case 'set_pinned': {
      const row = target(args.session_id)
      if (row) row.pinned = args.pinned === true
      return { ok: true }
    }
    case 'move_sessions': {
      for (const id of args.session_ids as string[]) {
        const row = target(id)
        if (!row) continue
        const sectionId = String(args.section_id)
        row.group = sectionId === 'sessions' ? null : { id: sectionId, name: sectionName(sectionId) }
        if (sectionId !== 'sessions') row.pinned = false
      }
      return { ok: true }
    }
    case 'detach_session':
      return { detached: true }
    case 'create_section': {
      const id = `g${app.sections.length}`
      const created = { ...app.sections[2]!, id, name: String(args.name), order: 3.5 }
      app.sections.push(created)
      return { id }
    }
    case 'rename_section': {
      const sec = app.sections.find(x => x.id === args.section_id)
      if (sec) sec.name = String(args.name)
      for (const row of app.listed) {
        if (row.group && row.group.id === args.section_id) row.group.name = String(args.name)
      }
      return { ok: true }
    }
    case 'delete_section': {
      app.sections = app.sections.filter(x => x.id !== args.section_id)
      for (const row of app.listed) if (row.group?.id === args.section_id) row.group = null
      return { ok: true }
    }
    default:
      throw new Error(`unexpected tool ${tool}`)
  }
}

/** 不带状态改动的 list_sessions 回答，供 override 在其上改字段。 */
const answerList = (args: Record<string, unknown>) =>
  (args.include_archived === true ? LISTED : LISTED.filter(r => !r.isArchived)).slice(0, Number(args.limit)) as Listed[]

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
  toasts: string[]
}

function mockService(on: On, calls: Call[], setup: Setup = {}): Mocked {
  const clock = mock.clock(on, { now: NOW })
  const { store, writes } = memoryStore(on, setup.store)
  const app = appState()
  on('mcp.call', (_, e) => {
    calls.push({ server: e.server, tool: e.tool, args: e.args })
    const isOversize =
      e.tool === 'list_sessions' &&
      setup.oversizeAbove !== undefined &&
      Number(e.args.limit) > setup.oversizeAbove
    const value = setup.override?.(e.tool, e.args) ?? answer(app, e.tool, e.args)
    if (value instanceof Error) {
      return { value: { content: [{ type: 'text', text: value.message }], isError: true } } as never
    }
    const text = isOversize ? OVERSIZE : JSON.stringify(value)
    return { value: { content: [{ type: 'text', text }], isError: false } } as never
  })
  const toasts: string[] = []
  on('ui.toast', (_, e) => {
    toasts.push(e.text)
    return { value: undefined } as never
  })
  return { store, writes, clock, toasts }
}

/** 画出来的文字，按先后顺序：Text 和按钮文字（分区标题、菜单项都是按钮）。 */
const texts = async (ui: { findAll: (q: object) => Promise<{ type: string; text: string }[]> }) =>
  (await ui.findAll({})).filter(el => el.type === 'Text' || el.type === 'Button').map(el => el.text)

/** 文字在页面里的先后顺序与给出的一致，并且都在。 */
function expectOrder(all: string[], order: string[]): void {
  const at = order.map(t => all.indexOf(t))
  expect(order.filter((_, i) => at[i] === -1)).toEqual([])
  expect(at).toEqual([...at].sort((a, b) => a - b))
}

/** 分区标题的文字：按钮上的名称、（折叠时的）数量和箭头，自建分区后面跟着 ⋯，如「评估  ▾⋯」「未分组 1  ▸」。 */
async function header(ui: { find: (q: { key: string }) => Promise<{ text: string } | undefined> }, id: string) {
  return (await ui.find({ key: `header:${id}` }))?.text
}

test('活跃：进行中在最前，其后置顶、自建分区、未分组按时间；子会话挂在父会话下', async ($, on) => {
  const calls: Call[] = []
  const { store } = mockService(on, calls)

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })

  const lists = calls.filter(c => c.tool === 'list_sessions').map(c => c.args)
  expect(lists).toEqual([
    { include_archived: false, limit: 100 },
    { include_archived: true, limit: 100 },
  ])
  expect(calls.filter(c => c.tool === 'list_sections').map(c => c.server)).toEqual(['ccd_sidebar'])

  expect((await ui.find({ key: 'tab-button:active' }))?.text).toBe('活跃 6')
  expect((await ui.find({ key: 'tab-button:archived' }))?.text).toBe('已归档 1')
  const all = await texts(ui)
  // 进行中（最近 10 分钟有活动的会话，子会话跟着父会话）→ 置顶 → 评估 → 空分区 → 未分组（按日期）
  expectOrder(all, [
    '进行中  ▾',
    '本会话',
    '工作中的会话',
    '进程在跑的空闲会话',
    '置顶  ▾',
    '已停止的会话',
    '评估  ▾',
    '分区里的会话',
    '空分区  ▾',
    '未分组  ▾',
    '昨天',
    '昨天的会话',
  ])
  expect(await header(ui, 'in-progress')).toBe('进行中  ▾')
  // 定时任务分区不显示；空的自建分区只有标题
  expect(await ui.find({ key: 'section:routines' })).toBeUndefined()
  expect((await ui.find({ key: 'section:g2' }))?.text).toBe('空分区  ▾⋯')
  // 「评估」只数留在分区里的会话：local_run 跟着父会话去了进行中
  expect(await header(ui, 'g1')).toBe('评估  ▾⋯')
  expect(await header(ui, 'sessions')).toBe('未分组  ▾')
  // 父会话和子会话合成一张卡片，子会话缩进在卡片里；整行「▾ N 个子会话」点了折叠（存进折叠列表），再点展开
  const family = await ui.find({ key: 'family:local_busy' })
  expect(family?.props.borderStyle).toBe('round')
  expect((await ui.find({ key: 'children:local_busy' }))?.text).toContain('进程在跑的空闲会话')
  expect((await ui.find({ key: 'children:local_busy' }))?.props.marginLeft).toBe(2)
  expect(await ui.find({ key: 'family:local_self' })).toBeUndefined()
  expect((await ui.find({ key: 'fold:local_busy' }))?.text).toBe('▾  1 个子会话')
  expect(await ui.find({ key: 'fold:local_run' })).toBeUndefined()
  // 卡片里一行样式的子会话不显示模型
  expect((await ui.find({ key: 'row:local_yday' }))?.text).toContain('Opus 5.5')
  await ui.press({ key: 'fold:local_busy' })
  expect(await ui.find({ key: 'row:local_run' })).toBeUndefined()
  expect((await ui.find({ key: 'fold:local_busy' }))?.text).toBe('▸  1 个子会话')
  expect(store['collapsed-sections']).toEqual(['fold:local_busy'])
  await ui.press({ key: 'fold:local_busy' })
  expect(await ui.find({ key: 'row:local_run' })).toBeDefined()

  // 工作中的状态点是会动的 SVG
  const dots = (await ui.findAll({ type: 'Svg' })).filter(s => s.props.alt === '工作中')
  expect(dots.length).toBe(2)

  // 进程在跑的两行（项目 · 模型 · 强度、PR、用量条），已停止的一行
  expect(all).toContain('w · Opus 5.5 · 1M · 高')
  expect(all).toContain('tpa · Opus 5.5 · 1M · 超高')
  expect(all).toContain('PR #97 进行中')
  expect(all).toContain('85% · 850k')
  expect(all).toContain('Sonnet 5.5')
  expect(all).toContain('1小时')

  // 已停止的会话不取用量
  const usageIds = calls.filter(c => c.tool === 'get_usage').map(c => c.args.session_id)
  expect(usageIds.sort()).toEqual(['local_busy', 'local_run', 'self'])

  // 两周前的会话不显示
  expect(all.some(t => t.includes('三周前'))).toBe(false)
  expect(await ui.find({ key: 'row:local_old' })).toBeUndefined()
  await ui.press({ key: 'tab-button:archived' })
  expect(await ui.find({ key: 'row:local_old' })).toBeDefined()
  expect(await ui.find({ key: 'row:local_self' })).toBeUndefined()
  expect(await ui.find({ key: 'row:local_ancient' })).toBeUndefined()
  await ui.unmount()
})

test('分区可折叠，折叠状态写进 store 供各会话共用', async ($, on) => {
  const { store } = mockService(on, [])
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })

  await ui.press({ key: 'toggle:sessions' })
  expect(await header(ui, 'sessions')).toBe('未分组 1  ▸')
  expect(await ui.find({ key: 'row:local_yday' })).toBeUndefined()
  expect(store['collapsed-sections']).toEqual(['sessions'])
  await ui.press({ key: 'toggle:in-progress' })
  expect(await ui.find({ key: 'row:local_busy' })).toBeUndefined()
  expect(store['collapsed-sections']).toEqual(['sessions', 'in-progress'])

  // 搜索时折叠的分区也展开，没有命中的分区不显示
  await ui.input({ key: 'search', text: '昨天', kind: 'change' })
  expect(await ui.find({ key: 'row:local_yday' })).toBeDefined()
  expect(await ui.find({ key: 'section:g2' })).toBeUndefined()
  await ui.press({ key: 'clear-search' })

  await ui.press({ key: 'toggle:sessions' })
  await ui.press({ key: 'toggle:in-progress' })
  expect(await ui.find({ key: 'row:local_yday' })).toBeDefined()
  expect(store['collapsed-sections']).toEqual([])
  await ui.unmount()
})

test('取不到分区列表时按会话上的分组拼出分区', async ($, on) => {
  mockService(on, [], {
    override: tool => (tool === 'list_sections' ? new Error('no app window') : undefined),
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })

  expect((await texts(ui)).some(t => t.includes('刷新失败'))).toBe(false)
  expect(await header(ui, 'g1')).toBe('评估  ▾⋯')
  expect(await ui.find({ key: 'row:local_idle' })).toBeDefined()
  await ui.unmount()
})

type Pressable = {
  press: (target: { key: string }) => Promise<unknown>
  find: (query: { key: string }) => Promise<unknown>
}

/** 刷新后点开某个会话的「⋯」菜单。 */
async function openMenu(ui: Pressable, id: string) {
  await ui.press({ key: 'refresh' })
  if ((await ui.find({ key: `menu:${id}` })) === undefined) await ui.press({ key: `info:${id}` })
}

/** 刷新后从「⋯」菜单展开某个会话的详情。 */
async function openDetail(ui: Pressable, id: string) {
  await openMenu(ui, id)
  await ui.press({ key: `detail-toggle:${id}` })
}

test('菜单里重命名：标题原地变成输入框，回车调 set_session_title，标题立即更新；本会话用 self', async ($, on) => {
  const calls: Call[] = []
  mockService(on, calls)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await openMenu(ui, 'local_run')

  await ui.press({ key: 'rename-open:local_run' })
  // 菜单收起，标题换成输入框
  expect(await ui.find({ key: 'menu:local_run' })).toBeUndefined()
  expect(await ui.find({ key: 'open:local_run' })).toBeUndefined()
  expect((await ui.find({ key: 'rename:local_run' }))?.props.value).toBe('进程在跑的空闲会话')
  await ui.input({ key: 'rename:local_run', text: '新名字', kind: 'change' })
  await ui.input({ key: 'rename:local_run', text: '  新名字 ' })
  const renames = calls.filter(c => c.tool === 'set_session_title')
  expect(renames).toEqual([
    { server: 'ccd_session_mgmt', tool: 'set_session_title', args: { session_id: 'local_run', title: '新名字' } },
  ])
  expect((await ui.find({ key: 'open:local_run' }))?.text).toBe('新名字')

  expect(await ui.find({ key: 'rename:local_run' })).toBeUndefined()

  // ✕ 取消；留空回车也当取消，都不调用
  await ui.press({ key: 'info:local_run' })
  await ui.press({ key: 'rename-open:local_run' })
  await ui.press({ key: 'rename-cancel:local_run' })
  await ui.press({ key: 'info:local_run' })
  await ui.press({ key: 'rename-open:local_run' })
  await ui.input({ key: 'rename:local_run', text: '   ' })
  expect(calls.filter(c => c.tool === 'set_session_title').length).toBe(1)
  expect((await ui.find({ key: 'open:local_run' }))?.text).toBe('新名字')

  await ui.press({ key: 'info:local_self' })
  await ui.press({ key: 'rename-open:local_self' })
  await ui.input({ key: 'rename:local_self', text: '本会话改名' })
  expect(calls.filter(c => c.tool === 'set_session_title').at(-1)?.args).toEqual({
    session_id: 'self',
    title: '本会话改名',
  })
  await ui.unmount()
})

test('置顶与取消置顶：调 set_pinned，会话随即移到置顶分区；进行中的会话仍排在置顶前面', async ($, on) => {
  const calls: Call[] = []
  mockService(on, calls)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await openMenu(ui, 'local_grouped')

  expect((await ui.find({ key: 'pin:local_grouped' }))?.text).toBe('置顶')
  await ui.press({ key: 'pin:local_grouped' })
  expect(await ui.find({ key: 'menu:local_grouped' })).toBeUndefined()
  expect(calls.filter(c => c.tool === 'set_pinned')).toEqual([
    { server: 'ccd_sidebar', tool: 'set_pinned', args: { session_id: 'local_grouped', pinned: true } },
  ])
  expect(await header(ui, 'pinned')).toBe('置顶  ▾')
  expectOrder(await texts(ui), ['置顶  ▾', '已停止的会话', '分区里的会话', '评估  ▾'])

  // 置顶了进行中的会话：仍在进行中里，不进置顶
  await ui.press({ key: 'info:local_busy' })
  await ui.press({ key: 'pin:local_busy' })
  expect(await header(ui, 'pinned')).toBe('置顶  ▾')
  expect(await header(ui, 'in-progress')).toBe('进行中  ▾')

  await ui.press({ key: 'info:local_grouped' })
  expect((await ui.find({ key: 'pin:local_grouped' }))?.text).toBe('取消置顶')
  await ui.press({ key: 'pin:local_grouped' })
  expect(calls.filter(c => c.tool === 'set_pinned').at(-1)?.args).toEqual({
    session_id: 'local_grouped',
    pinned: false,
  })
  expect(await header(ui, 'pinned')).toBe('置顶  ▾')
  await ui.unmount()
})

test('移到分区：调 move_sessions；移回未分组用 sessions；移进分区取消置顶', async ($, on) => {
  const calls: Call[] = []
  mockService(on, calls)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await openMenu(ui, 'local_idle')

  // 「移到分区 ›」展开各分区，当前所在的打勾
  expect(await ui.find({ key: 'move:local_idle:g1' })).toBeUndefined()
  await ui.press({ key: 'move-open:local_idle' })
  expect((await ui.find({ key: 'move:local_idle:sessions' }))?.text).toBe('✓ 未分组')
  expect((await ui.find({ key: 'move:local_idle:g1' }))?.text).toBe('\u3000 评估')
  expect(await ui.find({ key: 'move:local_idle:pinned' })).toBeUndefined()

  await ui.press({ key: 'move:local_idle:g2' })
  expect(calls.filter(c => c.tool === 'move_sessions')).toEqual([
    { server: 'ccd_sidebar', tool: 'move_sessions', args: { session_ids: ['local_idle'], section_id: 'g2' } },
  ])
  expect(await ui.find({ key: 'menu:local_idle' })).toBeUndefined()
  expect(await header(ui, 'g2')).toBe('空分区  ▾⋯')
  expect(await ui.find({ key: 'section:pinned' })).toBeUndefined()

  await ui.press({ key: 'info:local_idle' })
  await ui.press({ key: 'move-open:local_idle' })
  await ui.press({ key: 'move:local_idle:sessions' })
  expect(calls.filter(c => c.tool === 'move_sessions').at(-1)?.args).toEqual({
    session_ids: ['local_idle'],
    section_id: 'sessions',
  })
  // 点当前所在的分区不调用
  await ui.press({ key: 'info:local_idle' })
  await ui.press({ key: 'move-open:local_idle' })
  await ui.press({ key: 'move:local_idle:sessions' })
  expect(calls.filter(c => c.tool === 'move_sessions').length).toBe(2)
  await ui.unmount()
})

test('移到顶层：只对本会话（或本会话启动的）子会话出现，要确认，调 detach_session', async ($, on) => {
  const calls: Call[] = []
  // 和 app 一样：移到顶层之后 get_session 带上 detached
  let isDetached = false
  mockService(on, calls, {
    override: (tool, args) => {
      if (tool === 'detach_session') isDetached = true
      return tool === 'get_session' && args.session_id === 'self'
        ? { ...SELF, parentSessionId: 'local_busy', detached: isDetached }
        : undefined
    },
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await openMenu(ui, 'local_self')
  expect((await ui.find({ key: 'children:local_busy' }))?.text).toContain('本会话')

  // 别的会话启动的子会话（local_run 由 local_busy 启动）不给这一项
  await ui.press({ key: 'info:local_run' })
  expect(await ui.find({ key: 'detach:local_run' })).toBeUndefined()
  await ui.press({ key: 'info:local_self' })

  await ui.press({ key: 'detach:local_self' })
  expect(calls.some(c => c.tool === 'detach_session')).toBe(false)
  await ui.press({ key: 'detach-cancel:local_self' })
  await ui.press({ key: 'detach:local_self' })
  await ui.press({ key: 'detach-confirm:local_self' })
  expect(calls.filter(c => c.tool === 'detach_session')).toEqual([
    { server: 'ccd_session_mgmt', tool: 'detach_session', args: { session_id: 'self' } },
  ])
  expect((await ui.find({ key: 'children:local_busy' }))?.text ?? '').not.toContain('本会话')
  expect(await ui.find({ key: 'row:local_self' })).toBeDefined()
  await ui.unmount()
})

test('子会话移到别的分区后不再挂在父会话下，显示在新分区里', async ($, on) => {
  const calls: Call[] = []
  mockService(on, calls)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  // local_run 由 local_busy 启动、自己放在「评估」：不在进行中时，显示在评估里而不是父会话的卡片里
  await ui.press({ key: 'refresh' })
  await ui.press({ key: 'toggle:in-progress' })
  await ui.press({ key: 'toggle:in-progress' })
  expect((await ui.find({ key: 'section:g1' }))?.text ?? '').not.toContain('进程在跑的空闲会话')

  await ui.press({ key: 'info:local_grouped' })
  await ui.press({ key: 'move-open:local_grouped' })
  await ui.press({ key: 'move:local_grouped:g2' })
  expect((await ui.find({ key: 'section:g2' }))?.text).toContain('分区里的会话')
  await ui.unmount()
})

test('移到顶层后把 detached 写进详情缓存，刷新后已停止的子会话不会又挂回父会话下', async ($, on) => {
  // local_idle 已停止、由本会话启动；列表每次都带回 startedBy，get_session 带 parentSessionId，移到顶层后带 detached
  let isDetached = false
  const { store } = mockService(on, [], {
    override: (tool, args) => {
      if (tool === 'detach_session') isDetached = true
      if (tool === 'get_session' && args.session_id === 'local_idle') {
        return { ...LISTED.find(r => r.sessionId === 'local_idle'), parentSessionId: 'local_self', detached: isDetached }
      }
      if (tool !== 'list_sessions') return undefined
      return answerList(args).map(r => (r.sessionId === 'local_idle' ? { ...r, startedBy: 'local_self' } : r))
    },
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })
  expect((await ui.find({ key: 'children:local_self' }))?.text).toContain('已停止的会话')

  await openMenu(ui, 'local_idle')
  await ui.press({ key: 'detach:local_idle' })
  await ui.press({ key: 'detach-confirm:local_idle' })
  await ui.press({ key: 'refresh' })
  const cache = store['session-info'] as Record<string, { detached?: boolean }>
  expect(cache.local_idle?.detached).toBe(true)
  expect(await ui.find({ key: 'children:local_self' })).toBeUndefined()
  expect((await ui.find({ key: 'section:pinned' }))?.text).toContain('已停止的会话')
  await ui.unmount()
})

test('改动后：租约在别的会话手里时不自己刷新，只把快照标成过期', async ($, on) => {
  const calls: Call[] = []
  const { store } = mockService(on, calls)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await openMenu(ui, 'local_grouped')
  const lists = () => calls.filter(c => c.tool === 'list_sessions').length
  const before = lists()
  store['refresh-lease'] = { owner: 'local_other', until: NOW + 30_000 }
  await ui.press({ key: 'pin:local_grouped' })
  expect(lists()).toBe(before)
  expect((store.snapshot as { fetchedAt: number }).fetchedAt).toBeLessThanOrEqual(NOW - 60_000)
  // 置顶的显示先改好了
  expect(await header(ui, 'pinned')).toBe('置顶  ▾')
  expect((await ui.find({ key: 'section:pinned' }))?.text).toContain('分区里的会话')
  await ui.unmount()
})

test('app 拒绝改动时提示原因，显示不变', async ($, on) => {
  const calls: Call[] = []
  const { toasts } = mockService(on, calls, {
    override: tool => (tool === 'set_pinned' ? new Error('The user declined') : undefined),
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await openMenu(ui, 'local_busy')

  await ui.press({ key: 'pin:local_busy' })
  expect(toasts.at(-1)).toBe('置顶失败：set_pinned 出错：The user declined')
  await ui.press({ key: 'info:local_busy' })
  expect((await ui.find({ key: 'pin:local_busy' }))?.text).toBe('置顶')
  expect(await header(ui, 'pinned')).toBe('置顶  ▾')
  await ui.unmount()
})

test('分区管理：新建、改名、删除（要确认），删除后会话回到未分组', async ($, on) => {
  const calls: Call[] = []
  const { store } = mockService(on, calls)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })

  // 新建
  await ui.press({ key: 'new-section-open' })
  await ui.input({ key: 'new-section-name', text: '  ' })
  expect(calls.some(c => c.tool === 'create_section')).toBe(false)
  await ui.input({ key: 'new-section-name', text: '研究' })
  expect(calls.filter(c => c.tool === 'create_section')).toEqual([
    { server: 'ccd_sidebar', tool: 'create_section', args: { name: '研究' } },
  ])
  expect(await ui.find({ key: 'new-section-name' })).toBeUndefined()

  // 改名：内置分区没有「⋯」
  expect(await ui.find({ key: 'section-menu:sessions' })).toBeUndefined()
  await ui.press({ key: 'section-menu:g1' })
  expect((await ui.find({ key: 'section-name:g1' }))?.props.value).toBe('评估')
  await ui.input({ key: 'section-name:g1', text: '评测' })
  expect(calls.filter(c => c.tool === 'rename_section').map(c => c.args)).toEqual([
    { section_id: 'g1', name: '评测' },
  ])
  expect(await header(ui, 'g1')).toBe('评测  ▾⋯')
  const snap = store.snapshot as { sections: { id: string; name: string }[] }
  expect(snap.sections.find(sec => sec.id === 'g1')?.name).toBe('评测')

  // 删除：第一次只出确认，取消后再来
  await ui.press({ key: 'section-menu:g1' })
  await ui.press({ key: 'section-delete:g1' })
  expect(calls.some(c => c.tool === 'delete_section')).toBe(false)
  await ui.press({ key: 'section-delete-cancel:g1' })
  expect(await ui.find({ key: 'section-delete-confirm:g1' })).toBeUndefined()
  await ui.press({ key: 'section-delete:g1' })
  await ui.press({ key: 'section-delete-confirm:g1' })
  expect(calls.filter(c => c.tool === 'delete_section').map(c => c.args)).toEqual([{ section_id: 'g1' }])
  expect(await ui.find({ key: 'section:g1' })).toBeUndefined()
  expect(await header(ui, 'sessions')).toBe('未分组  ▾')
  await ui.unmount()
})

const row = (id: string, minutesAgo: number, extra: Partial<SessionRow> = {}): SessionRow => ({
  id,
  title: id,
  cwd: '/w',
  isArchived: false,
  isRunning: false,
  isSelf: false,
  lastActivityAt: ago(minutesAgo),
  ...extra,
})

test('时间分组：今天、昨天、本周（周一起）、更早', () => {
  // 按本地时间算：从当天 0 点往前推
  const midnight = new Date(NOW)
  midnight.setHours(0, 0, 0, 0)
  const at = (ms: number) => row('x', (NOW - ms) / 60_000)
  const dayMs = 86_400_000
  expect(timeBucket(at(midnight.getTime()), NOW)).toBe('today')
  expect(timeBucket(at(midnight.getTime() - 1), NOW)).toBe('yesterday')
  expect(timeBucket(at(midnight.getTime() - dayMs), NOW)).toBe('yesterday')
  // NOW 是周四：周一 0 点之后算本周
  const monday = midnight.getTime() - 3 * dayMs
  expect(timeBucket(at(monday), NOW)).toBe('week')
  expect(timeBucket(at(monday - 1), NOW)).toBe('earlier')
  expect(timeBucket(row('x', 0, { lastActivityAt: undefined }), NOW)).toBe('earlier')
  expect(timeBucket(row('x', 0, { lastActivityAt: undefined, isSelf: true }), NOW)).toBe('today')
})

test('嵌套：子会话挂在父会话下，跟着父会话进分区；移到顶层的不挂；有环也不死循环', () => {
  const parent = row('p', 10, { groupId: 'g1' })
  const child = row('c', 5, { parentId: 'p' })
  const grandchild = row('gc', 1, { info: { parentSessionId: 'c' } })
  const detached = row('d', 2, { parentId: 'p', info: { detached: true } })
  const orphan = row('o', 3, { parentId: 'missing' })
  const all = [parent, child, grandchild, detached, orphan]

  const tree = buildTree(sortInSection(all, { sortBy: 'recency', ascending: false }), all)
  expect(tree.map(n => `${n.row.id}:${n.depth}`)).toEqual(['d:0', 'o:0', 'p:0', 'c:1', 'gc:2'])

  const sections: SidebarSection[] = [
    { id: 'g1', kind: 'manual', name: 'G', groupBy: 'none', sortBy: 'recency', ascending: false },
    { id: 'sessions', kind: 'sessions', name: '', groupBy: 'date', sortBy: 'recency', ascending: false },
  ]
  const placed = placeInSections(all, sections)
  expect(placed.get('g1')?.map(r => r.id).sort()).toEqual(['c', 'gc', 'p'])
  expect(placed.get('sessions')?.map(r => r.id).sort()).toEqual(['d', 'o'])

  // 子会话自己置顶、或放进和父会话不同的分区：按它自己的位置放，不再挂着
  const pinnedChild = row('pc', 4, { parentId: 'p', isPinned: true })
  const movedChild = row('mc', 4, { parentId: 'p', groupId: 'g2' })
  const withOwn = [parent, pinnedChild, movedChild]
  const ownSections: SidebarSection[] = [
    { id: 'pinned', kind: 'pinned', name: '', groupBy: 'none', sortBy: 'recency', ascending: false },
    ...sections.slice(0, 1),
    { id: 'g2', kind: 'manual', name: 'G2', groupBy: 'none', sortBy: 'recency', ascending: false },
    ...sections.slice(1),
  ]
  const own = placeInSections(withOwn, ownSections)
  expect(own.get('pinned')?.map(r => r.id)).toEqual(['pc'])
  expect(own.get('g2')?.map(r => r.id)).toEqual(['mc'])
  expect(own.get('g1')?.map(r => r.id)).toEqual(['p'])

  const a = row('a', 1, { parentId: 'b' })
  const b = row('b', 2, { parentId: 'a' })
  expect(buildTree([a, b], [a, b]).map(n => n.row.id).sort()).toEqual(['a', 'b'])
  expect([...placeInSections([a, b], sections).values()].flat().length).toBe(2)
})

test('分区内排序沿用原生设置：按名称、按时间正反序，当前会话在最前', () => {
  const rows = [row('b', 1), row('a', 3), row('c', 2), row('self', 9, { isSelf: true })]
  expect(sortInSection(rows, { sortBy: 'alpha', ascending: false }).map(r => r.id)).toEqual(['self', 'a', 'b', 'c'])
  expect(sortInSection(rows, { sortBy: 'recency', ascending: false }).map(r => r.id)).toEqual(['self', 'b', 'c', 'a'])
  expect(sortInSection(rows, { sortBy: 'recency', ascending: true }).map(r => r.id)).toEqual(['self', 'a', 'c', 'b'])
})

test('「⋯」菜单：对应原生的会话菜单；点「详情」展开详情和上下文构成，再点收起', async ($, on) => {
  mockService(on, [])

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })

  expect(await ui.find({ key: 'menu:local_run' })).toBeUndefined()
  expect((await ui.find({ key: 'info:local_run' }))?.text).toBe('⋯')
  // 「⋯」一直显示，不放进悬停才显示的容器（那样会一直闪、点不到）
  expect(await ui.find({ key: 'info-wrap:local_run' })).toBeUndefined()
  expect((await ui.find({ key: 'info:local_run' }))?.props.dimColor).toBe(true)
  await ui.press({ key: 'info:local_run' })
  const menu = await ui.find({ key: 'menu:local_run' })
  expect((await ui.findAll({ type: 'Button' }))
    .map(b => b.key ?? '')
    .filter(key => key.endsWith(':local_run') && !/^(open|info|fold):/.test(key)))
    .toEqual(['pin:local_run', 'rename-open:local_run', 'move-open:local_run', 'detail-toggle:local_run', 'copy:local_run'])
  expect(menu).toBeDefined()
  await ui.press({ key: 'detail-toggle:local_run' })
  expect(await ui.find({ key: 'menu:local_run' })).toBeUndefined()
  expect(await ui.find({ key: 'detail:local_run' })).toBeDefined()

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

  // 一次只展开一个：展开本会话时收起前一个；本会话卡片里有权限模式和快速模式
  await ui.press({ key: 'info:local_self' })
  await ui.press({ key: 'detail-toggle:local_self' })
  expect(await ui.find({ key: 'detail:local_run' })).toBeUndefined()
  const self = await texts(ui)
  expect(self).toContain('bypassPermissions')
  expect(self).toContain('关')

  await ui.press({ key: 'info:local_self' })
  expect((await ui.find({ key: 'detail-toggle:local_self' }))?.text).toBe('收起详情')
  await ui.press({ key: 'detail-toggle:local_self' })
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

test('刚从列表拿到的已停止会话，只补查缓存里没有的详情', async ($, on) => {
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
    // 终端画不出 Svg：状态点是文字，详情里的用量条退回 Progress
    if (surface === 'terminal') {
      expect(await ui.findAll({ type: 'Svg' })).toEqual([])
      expect((await texts(ui)).some(t => /85% · 850k \/ 1M/.test(t))).toBe(true)
    }

    // 两栏里除了打开、复制、切栏、折叠、分区管理、刷新，只有已归档的恢复按钮
    for (const tab of ['active', 'archived'] as const) {
      await ui.press({ key: `tab-button:${tab}` })
      const keys = (await ui.findAll({ type: 'Button' }))
        .map(b => b.key ?? '')
        .filter(key => !/^(open:|info:|fold:|tab-button:|toggle:|section-menu:|new-section-open)/.test(key))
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
  expect((await ui.find({ key: 'tab-button:active' }))?.text).toBe('活跃 6')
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
  await openDetail(ui, 'local_idle')

  expect((await texts(ui)).some(t => t.startsWith('上下文 40%') && t.endsWith('上次读数'))).toBe(true)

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
  await openDetail(ui, 'local_run')

  // 行尾的百分比变淡，详情里的用量条也变淡
  expect((await ui.find({ key: 'row:local_run' }))?.text).toContain('60%')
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
/** 启动会话；返回打开过的面板。注册过的命令记进 `registered`。 */
async function startSession($: Parameters<TestBody>[0], on: On, registered: string[] = []): Promise<string[]> {
  const opened: string[] = []
  on('command.register', (_, e) => {
    registered.push(e.name)
    return { value: { command: e.name } } as never
  })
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
  sections: [],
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
  // 已有快照：只取最近活动的一批，不再取完整列表
  expect(calls.filter(c => c.tool === 'list_sessions').map(c => c.args)).toEqual([{ include_archived: true, limit: 30 }])
  // 租约记的是本进程的随机 id，不是会话 id（认不出会话 id 的进程也不会撞上）
  expect((store['refresh-lease'] as { owner: string }).owner).toMatch(/^instance-/)
  const written = store.snapshot as { fetchedAt: number; rows: { id: string; isSelf: boolean }[] }
  // 检查从会话启动时算起每 5 秒一次：第 20 秒那次租约刚好到期
  expect(written.fetchedAt).toBe(NOW + 20_000)
  expect(written.rows.some(r => r.isSelf)).toBe(false)
})

test('折叠状态以 store 为准：别的会话的折叠不被冲掉，也会同步到本会话；刷新时清掉失效的记录', async ($, on) => {
  const { clock, store } = mockService(on, [], { store: { snapshot: snapshot(NOW) } })
  await startSession($, on)
  await clock.settle()
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })

  // 别的会话折叠了「评估」：5 秒内同步过来；本会话再折叠「未分组」，两条都在
  store['collapsed-sections'] = ['g1', 'fold:local_gone', 'g-deleted']
  await clock.advance(5_000)
  expect(await header(ui, 'g1')).toBe('评估 1  ▸⋯')
  await ui.press({ key: 'toggle:sessions' })
  expect(store['collapsed-sections']).toEqual(['g1', 'fold:local_gone', 'g-deleted', 'sessions'])

  await ui.press({ key: 'refresh' })
  expect(store['collapsed-sections']).toEqual(['g1', 'sessions'])
  await ui.unmount()
})

test('旧版写的快照（没有分区字段）照样能用', async ($, on) => {
  const calls: Call[] = []
  const old = { ...snapshot(NOW - 10_000) } as Record<string, unknown>
  delete old.sections
  const { clock } = mockService(on, calls, { store: { snapshot: old } })
  await startSession($, on)
  await clock.advance(1_000)
  expect(calls.filter(c => c.tool === 'list_sessions')).toEqual([])
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await texts(ui)).toContain('快照里的会话')
  await ui.unmount()
})

test('租约持有者为空（旧版里认不出自己的会话）时不当成自己的，租约到期前不刷新', async ($, on) => {
  const calls: Call[] = []
  const { clock } = mockService(on, calls, {
    store: { snapshot: snapshot(NOW - 120_000), 'refresh-lease': { owner: '', until: NOW + 20_000 } },
    // 本会话也认不出自己
    override: (tool, args) => (tool === 'get_session' && args.session_id === 'self' ? new Error('not ready') : undefined),
  })
  await startSession($, on)
  await clock.advance(15_000)
  expect(calls.filter(c => c.tool === 'list_sessions')).toEqual([])
})

test('一直认不出自己时，重试间隔逐次加倍', async ($, on) => {
  const calls: Call[] = []
  const { clock } = mockService(on, calls, {
    store: { snapshot: snapshot(NOW) },
    override: (tool, args) => (tool === 'get_session' && args.session_id === 'self' ? new Error('no service') : undefined),
  })
  await startSession($, on)
  await clock.advance(60_000)
  const selfLookups = calls.filter(c => c.tool === 'get_session' && c.args.session_id === 'self').length
  // 启动 1 次 + 检查时第 1、2(10s)、3(30s) 次，不是每 5 秒一次（那样是 13 次）
  expect(selfLookups).toBeLessThanOrEqual(5)
})

test('启动时没认出自己的，之后每次检查都重试，认出后能上报状态', async ($, on) => {
  let isReady = false
  const { clock, store } = mockService(on, [], {
    store: { snapshot: snapshot(NOW) },
    override: (tool, args) =>
      tool === 'get_session' && args.session_id === 'self' && !isReady ? new Error('not ready') : undefined,
  })
  on('tool.check', () => ({ decision: 'ask' }) as never)
  await startSession($, on)
  await clock.settle()
  isReady = true
  await clock.advance(5_000)
  await $.tool.check({ tool: 'Bash', command: 'ls' } as never)
  await clock.settle()
  expect(store['status:local_self']).toMatchObject({ state: 'permission', text: 'Bash' })
})

test('平时只取最近活动的一批合并进快照：其余沿用，已停止的轮流用 get_session 核对，查不到的去掉', async ($, on) => {
  const calls: Call[] = []
  // 快照里有 local_idle（已停止）、local_gone（已删除）、local_older（三周前）；最近一批里只有 local_busy
  const old = (id: string, title: string, minutes: number) => ({
    id, title, cwd: '/w', isArchived: false, isRunning: false, isSelf: false, lastActivityAt: ago(minutes), checkedAt: NOW - 600_000,
  })
  mockService(on, calls, {
    store: {
      snapshot: {
        version: 1,
        fetchedAt: NOW - 120_000,
        sections: [],
        rows: [
          old('local_idle', '旧标题', 90),
          old('local_gone', '已删除的会话', 120),
          old('local_older', '三周前', 21 * 1440),
          old('local_older2', '服务出错时的会话', 200),
        ],
      },
    },
    override: (tool, args) => {
      if (tool === 'list_sessions') return answerList(args).filter(r => r.sessionId === 'local_busy')
      if (tool === 'get_session' && args.session_id === 'local_gone') return new Error('Session local_gone not found.')
      // 服务暂时找不到工具：不能当成会话被删了
      if (tool === 'get_session' && args.session_id === 'local_older2') return new Error('MCP tool get_session not found')
      // 在原生侧边栏里改过名
      if (tool === 'get_session' && args.session_id === 'local_idle') {
        return { ...LISTED.find(r => r.sessionId === 'local_idle'), title: '原生里改的名字' }
      }
      return undefined
    },
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: 'refresh' })

  expect(calls.filter(c => c.tool === 'list_sessions').map(c => c.args)).toEqual([{ include_archived: true, limit: 30 }])
  expect(await ui.find({ key: 'row:local_busy' })).toBeDefined()
  expect((await ui.find({ key: 'open:local_idle' }))?.text).toBe('原生里改的名字')
  expect(await ui.find({ key: 'row:local_gone' })).toBeUndefined()
  expect(await ui.find({ key: 'row:local_older2' })).toBeDefined()
  expect(calls.some(c => c.tool === 'get_session' && c.args.session_id === 'local_older')).toBe(false)
  await ui.unmount()
})

/** 终端里的 Claude Code：引擎找不到桌面 app 的会话服务时，$.mcp.call 的报错。 */
const NO_SERVICE = (tool: string) =>
  new Error(`$.mcp.call: no connected MCP tool "${tool}" on a server named "ccd_session_mgmt"`)

test('终端里的 Claude Code 不支持：不注册 /sessions、不刷新、不抢租约、不打开面板', async ($, on) => {
  const calls: Call[] = []
  const { clock, store } = mockService(on, calls, {
    store: { 'pane-open': true, snapshot: snapshot(NOW - 600_000) },
    override: tool => NO_SERVICE(tool),
  })
  const registered: string[] = []
  const opened = await startSession($, on, registered)
  await clock.advance(120_000)

  expect(registered).toEqual([])
  expect(opened).toEqual([])
  expect(calls.filter(c => c.tool !== 'get_session')).toEqual([])
  expect(store['refresh-lease']).toBeUndefined()
  // 重试有间隔（最长 1 分钟），不是每 5 秒一次
  expect(calls.length).toBeLessThanOrEqual(8)

  expect(store['pane-open']).toBe(true)
})

test('桌面 app 刚启动时会话服务还没连上：连上后恢复刷新', async ($, on) => {
  const calls: Call[] = []
  let isConnected = false
  const { clock } = mockService(on, calls, {
    store: { snapshot: snapshot(NOW - 600_000) },
    override: tool => (isConnected ? undefined : NO_SERVICE(tool)),
  })
  const registered: string[] = []
  const opened = await startSession($, on, registered)
  expect(opened).toEqual([])
  expect(registered).toEqual([])
  await clock.advance(10_000)
  expect(calls.some(c => c.tool === 'list_sessions')).toBe(false)

  isConnected = true
  await clock.advance(70_000)
  expect(calls.some(c => c.tool === 'list_sessions')).toBe(true)
  // 连上后补上启动时跳过的：注册 /sessions、按用户设置打开面板
  expect(opened).toEqual(['session-board'])
  expect(registered).toEqual(['sessions'])
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await texts(ui)).some(t => t.includes('暂时连不上'))).toBe(false)
  await ui.unmount()
})

test('桌面端认出自己后服务暂时断开：面板先显示不可用，服务恢复后照常刷新', async ($, on) => {
  const calls: Call[] = []
  let isDown = false
  const { clock } = mockService(on, calls, {
    store: { snapshot: snapshot(NOW) },
    override: tool => (isDown ? NO_SERVICE(tool) : undefined),
  })
  await startSession($, on)
  await clock.advance(5_000)
  isDown = true
  await clock.advance(65_000)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await texts(ui)).toEqual(['暂时连不上 app 的会话服务，稍后自动重试。'])

  isDown = false
  const before = calls.filter(c => c.tool === 'list_sessions').length
  await clock.advance(130_000)
  expect(calls.filter(c => c.tool === 'list_sessions').length).toBeGreaterThan(before)
  expect((await texts(ui)).some(t => t.includes('暂时连不上'))).toBe(false)
  await ui.unmount()
})

test('用户关掉过面板后，新会话不再自动打开', async ($, on) => {
  const { clock } = mockService(on, [], { store: { 'pane-open': false, snapshot: snapshot(NOW) } })
  const opened = await startSession($, on)
  await clock.settle()
  expect(opened).toEqual([])
})

test('会话上报的状态：需要你、工作中的排在「进行中」，需要你在前并写明在等什么；待回复有标记', async ($, on) => {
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
  // 等授权的子会话排在进行中第一个（父会话已回合结束，不在进行中）；本会话在工作
  expectOrder(all, ['进行中  ▾', '进程在跑的空闲会话', '等你授权 · Bash', '本会话', '置顶  ▾', '未分组  ▾', '工作中的会话'])
  expect(await header(ui, 'in-progress')).toBe('进行中  ▾')
  expect((await ui.findAll({ type: 'Svg' })).some(s => s.props.alt === '需要你')).toBe(true)

  // 1 分钟前有活动的会话上报了「回合结束」：不算工作中，标「待回复」
  const busyRow = (await ui.find({ key: 'row:local_busy' }))?.text ?? ''
  expect(busyRow).toContain('待回复')
  expect(
    (await ui.findAll({ type: 'Svg' })).filter(s => s.props.alt === '工作中').length,
  ).toBe(1)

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
