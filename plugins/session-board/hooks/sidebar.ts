import type { SessionRow, SidebarSection } from '../types'

// app 自带的侧边栏 MCP 服务器及其工具：分区（即自定义分组）、置顶、移动
export const SIDEBAR_SERVER = 'ccd_sidebar'
export const TOOL_SECTIONS = 'list_sections'
export const TOOL_PIN = 'set_pinned'
export const TOOL_MOVE = 'move_sessions'
export const TOOL_CREATE_SECTION = 'create_section'
export const TOOL_RENAME_SECTION = 'rename_section'
export const TOOL_DELETE_SECTION = 'delete_section'
// 改名在会话管理服务里
export const TOOL_RENAME = 'set_session_title'

// 内置分区的 id：置顶、未分组
export const PINNED_ID = 'pinned'
export const UNGROUPED_ID = 'sessions'

type Rec = Record<string, unknown>

const isRec = (v: unknown): v is Rec =>
  typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): string | undefined =>
  typeof v === 'string' && v !== '' ? v : undefined

const GROUP_BY = ['date', 'state', 'none'] as const
const SORT_BY = ['recency', 'alpha', 'created'] as const

/**
 * list_sections 的结果：只留置顶、未分组和用户建的分区（routines 是定时任务，面板不显示）。
 * 分组方式、排序沿用原生侧边栏里各分区自己的设置。
 */
export function parseSections(payload: unknown): SidebarSection[] {
  if (!Array.isArray(payload)) {
    throw new Error(`list_sections 应返回数组，实际是 ${typeof payload}`)
  }
  return payload
    .flatMap((item): (SidebarSection & { order: number })[] => {
      if (!isRec(item)) return []
      const id = str(item.id)
      const kind = str(item.kind)
      if (id === undefined || (kind !== 'manual' && kind !== 'pinned' && kind !== 'sessions')) return []
      const groupBy = GROUP_BY.find(g => g === item.group_by) ?? 'none'
      const sortBy = SORT_BY.find(s => s === item.sort_by) ?? 'recency'
      return [
        {
          id,
          kind,
          name: str(item.name) ?? '',
          groupBy,
          sortBy,
          ascending: item.ascending === true,
          order: typeof item.order === 'number' ? item.order : 0,
        },
      ]
    })
    .sort((a, b) => a.order - b.order)
    .map(({ order: _order, ...section }) => section)
}

/**
 * 取不到分区列表（app 窗口没开）时，按会话上带的分组拼出分区，
 * 至少保证每个会话有地方放。
 */
export function sectionsFromRows(rows: readonly SessionRow[]): SidebarSection[] {
  const manual = new Map<string, string>()
  for (const row of rows) if (row.groupId) manual.set(row.groupId, row.groupName ?? '')
  const base = { groupBy: 'none', sortBy: 'recency', ascending: false } as const
  return [
    { ...base, id: PINNED_ID, kind: 'pinned', name: '' },
    ...[...manual].map(([id, name]) => ({ ...base, id, kind: 'manual' as const, name })),
    { ...base, id: UNGROUPED_ID, kind: 'sessions', name: '', groupBy: 'date' },
  ]
}

export function sectionLabel(section: SidebarSection): string {
  if (section.kind === 'pinned') return '置顶'
  if (section.kind === 'sessions') return '未分组'
  return section.name || '(未命名分区)'
}

/** 会话该放在哪个分区：置顶优先（原生侧边栏也是置顶后只显示在置顶里），其次所在分组。 */
export function sectionOf(row: SessionRow, sections: readonly SidebarSection[]): string {
  if (row.isPinned) return PINNED_ID
  if (row.groupId && sections.some(s => s.id === row.groupId)) return row.groupId
  return UNGROUPED_ID
}

export type TimeBucket = 'today' | 'yesterday' | 'week' | 'earlier'

export const BUCKET_LABELS: Record<TimeBucket, string> = {
  today: '今天',
  yesterday: '昨天',
  week: '本周',
  earlier: '更早',
}

/** 本地时间当天 0 点。 */
function startOfDay(ms: number): number {
  const d = new Date(ms)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

/** 按最近活动分到今天、昨天、本周（周一起）、更早；当前会话算今天。 */
export function timeBucket(row: SessionRow, now: number): TimeBucket {
  if (row.isSelf) return 'today'
  const at = row.lastActivityAt === undefined ? NaN : Date.parse(row.lastActivityAt)
  if (Number.isNaN(at)) return 'earlier'
  const today = startOfDay(now)
  if (at >= today) return 'today'
  // 跨夏令时那天不是整 24 小时，用 setDate 算前一天的 0 点
  const yesterday = new Date(today)
  yesterday.setDate(yesterday.getDate() - 1)
  if (at >= yesterday.getTime()) return 'yesterday'
  const weekday = (new Date(today).getDay() + 6) % 7
  const monday = new Date(today)
  monday.setDate(monday.getDate() - weekday)
  if (at >= monday.getTime()) return 'week'
  return 'earlier'
}

const BUCKET_ORDER: readonly TimeBucket[] = ['today', 'yesterday', 'week', 'earlier']

/** 分区内排序：按原生侧边栏该分区的设置；当前会话总在最前。 */
export function sortInSection(
  rows: readonly SessionRow[],
  section: Pick<SidebarSection, 'sortBy' | 'ascending'>,
): SessionRow[] {
  const key = (row: SessionRow): string =>
    section.sortBy === 'alpha'
      ? row.title.toLowerCase()
      : section.sortBy === 'created'
        ? (row.info?.createdAt ?? row.lastActivityAt ?? '')
        : (row.lastActivityAt ?? '')
  // 名称默认从 A 到 Z，时间默认从新到旧；ascending 反过来
  const isAscending = section.sortBy === 'alpha' ? !section.ascending : section.ascending
  return [...rows].sort((a, b) => {
    if (a.isSelf !== b.isSelf) return a.isSelf ? -1 : 1
    const order = key(a).localeCompare(key(b))
    return isAscending ? order : -order
  })
}

export type TreeNode = { row: SessionRow; depth: number }

// 子会话最多缩进这么多层，再深的按最深一层画，避免窄面板里挤没了标题
export const MAX_DEPTH = 3

/** 会话的父会话 id：启动它的会话；被移到顶层（detached）的不算。 */
export function parentOf(row: SessionRow): string | undefined {
  if (row.info?.detached === true) return undefined
  return row.parentId ?? row.info?.parentSessionId
}

/**
 * 把一组会话排成树：父会话在这组里的，挂到父会话下面（按 `order` 的先后），
 * 父会话不在这组里的留在顶层。`order` 已按分区的排序排好。
 */
export function buildTree(order: readonly SessionRow[], all: readonly SessionRow[]): TreeNode[] {
  const present = new Set(all.map(r => r.id))
  const children = new Map<string, SessionRow[]>()
  const roots: SessionRow[] = []
  for (const row of order) {
    const parent = parentOf(row)
    if (parent !== undefined && parent !== row.id && present.has(parent)) {
      children.set(parent, [...(children.get(parent) ?? []), row])
    } else {
      roots.push(row)
    }
  }
  const nodes: TreeNode[] = []
  const seen = new Set<string>()
  const walk = (row: SessionRow, depth: number) => {
    // 数据里若有环，每个会话只画一次
    if (seen.has(row.id)) return
    seen.add(row.id)
    nodes.push({ row, depth: Math.min(depth, MAX_DEPTH) })
    for (const child of children.get(row.id) ?? []) walk(child, depth + 1)
  }
  for (const row of roots) walk(row, 0)
  // 只在环里、没有根能走到的会话，放到最后
  for (const row of order) if (!seen.has(row.id)) walk(row, 0)
  return nodes
}

/** `roots` 加上它们在 `all` 里的各级子会话，顺序是 roots 在前、子会话按 `all` 的顺序在后。 */
export function withDescendants(roots: readonly SessionRow[], all: readonly SessionRow[]): SessionRow[] {
  const ids = new Set(roots.map(r => r.id))
  const result = [...roots]
  let isGrowing = true
  while (isGrowing) {
    isGrowing = false
    for (const row of all) {
      const parent = parentOf(row)
      if (!ids.has(row.id) && parent !== undefined && ids.has(parent)) {
        ids.add(row.id)
        result.push(row)
        isGrowing = true
      }
    }
  }
  return result
}

/** 分区里的一个时间段，或者不按时间分时的整段（bucket 为 undefined）。 */
export type SectionChunk = { bucket?: TimeBucket; nodes: TreeNode[] }

/**
 * 把一个分区里的会话排好：子会话跟着父会话走（父会话所在的分区、时间段），
 * 分区设成按日期分组时再按顶层会话的最近活动切成今天、昨天、本周、更早。
 */
export function layoutSection(
  rows: readonly SessionRow[],
  section: Pick<SidebarSection, 'groupBy' | 'sortBy' | 'ascending'>,
  placed: readonly SessionRow[],
  now: number,
): SectionChunk[] {
  const tree = buildTree(sortInSection(rows, section), placed)
  if (section.groupBy !== 'date') return tree.length === 0 ? [] : [{ nodes: tree }]
  const chunks = new Map<TimeBucket, TreeNode[]>()
  let current: TimeBucket = 'today'
  for (const node of tree) {
    if (node.depth === 0) current = timeBucket(node.row, now)
    chunks.set(current, [...(chunks.get(current) ?? []), node])
  }
  return BUCKET_ORDER.flatMap(bucket => {
    const nodes = chunks.get(bucket)
    return nodes ? [{ bucket, nodes }] : []
  })
}

/**
 * 把活跃会话分进各分区。子会话默认跟着父会话（原生侧边栏也把子会话挂在父会话下），
 * 但子会话自己置顶了、或被放进了和父会话不同的分区，就按它自己的位置放，不再挂着。
 */
export function placeInSections(
  rows: readonly SessionRow[],
  sections: readonly SidebarSection[],
): Map<string, SessionRow[]> {
  const byId = new Map(rows.map(r => [r.id, r]))
  const home = new Map<string, string>()
  const resolve = (row: SessionRow, trail: Set<string>): string => {
    const known = home.get(row.id)
    if (known !== undefined) return known
    const own = sectionOf(row, sections)
    const parentId = parentOf(row)
    const parent = parentId === undefined ? undefined : byId.get(parentId)
    let section = own
    if (parent !== undefined && !trail.has(parent.id)) {
      const parentSection = resolve(parent, new Set(trail).add(row.id))
      if (own === UNGROUPED_ID || own === parentSection) section = parentSection
    }
    home.set(row.id, section)
    return section
  }
  const placed = new Map<string, SessionRow[]>(sections.map(s => [s.id, []]))
  for (const row of rows) {
    const id = resolve(row, new Set([row.id]))
    placed.set(id, [...(placed.get(id) ?? []), row])
  }
  return placed
}
