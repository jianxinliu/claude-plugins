export type ContextUsage = {
  tokensUsed: number
  contextWindow: number
  percentUsed: number
  autoCompactsAtPercent?: number
}

export type SessionRow = {
  id: string
  title: string
  cwd: string
  branch?: string
  isArchived: boolean
  isRunning: boolean
  isSelf: boolean
  lastActivityAt?: string
  prNumber?: number
  prState?: string
  // 在 app 里打开该会话的 claude:// 深链接；组织关闭了 app 链接时没有
  link?: string
  // 原生侧边栏里的自定义分组（即分区）；未分组或 app 还没报上来时没有
  groupId?: string
  groupName?: string
  // 原生侧边栏里置顶
  isPinned?: boolean
  // 启动它的会话（list_sessions 的 startedBy）；没有时看 info.parentSessionId
  parentId?: string
  // 最后一次从列表或 get_session 拿到这一行的时间（毫秒）；平时只取最近一批，其余按这个轮流核对
  checkedAt?: number
  // 运行中的会话每次刷新都取；取不到（空闲、启动中）时沿用上次的读数
  context?: ContextUsage
  // 读数的时间（毫秒）
  contextAt?: number
  // true：本次没取到，显示的是上次的读数
  isContextStale?: boolean
  // 来自 get_session，缓存在 $.store，悬停卡片展示
  info?: SessionInfo
  // 上下文按类别的构成；只有本次取到用量的会话才有
  categories?: ContextCategory[]
}

/** 悬停卡片展示的会话属性，取自 get_session。 */
export type SessionInfo = {
  model?: string
  effort?: string
  createdAt?: string
  branch?: string
  isRemote?: boolean
  fastMode?: string
  permissionMode?: string
  remoteControlState?: string
  parentSessionId?: string
  // true：子会话已被移到顶层，不再挂在父会话下
  detached?: boolean
  name?: string
  groupName?: string
}

/** 原生侧边栏的分区：置顶、未分组和用户建的分区，分组方式和排序沿用原生设置。 */
export type SidebarSection = {
  id: string
  kind: 'pinned' | 'manual' | 'sessions'
  // 内置分区没有名字
  name: string
  groupBy: 'date' | 'state' | 'none'
  sortBy: 'recency' | 'alpha' | 'created'
  ascending: boolean
}

/** 面板里正在编辑的东西：会话改名、分区改名 / 删除确认、新建分区、选目标分区、确认移到顶层。 */
export type Editing =
  | { kind: 'none' }
  | { kind: 'rename-session'; id: string; text: string }
  | { kind: 'section'; id: string; text: string; isConfirmingDelete: boolean }
  | { kind: 'new-section'; text: string }
  | { kind: 'move'; id: string }
  | { kind: 'detach'; id: string }

export type ContextCategory = { name: string; tokens: number }

/**
 * 各会话自己上报的状态（插件在每个会话里各跑一份，听本会话的事件写进 $.store）：
 * working 回合进行中；permission 等你授权；question 等你回答；notify 发了通知；done 回合结束、等你回复。
 */
export type AttentionState = 'working' | 'permission' | 'question' | 'notify' | 'done'

export type SessionStatus = { state: AttentionState; at: number; text?: string }

export type BoardMeta = {
  fetchedAt: number
  error?: string
  // 近两周的会话超过一批时的提示
  note?: string
}

declare module 'claude-code' {
  interface PluginState {
    'session-board': {
      sessions: Shaped<SessionRow[]>
      meta: Shaped<BoardMeta>
      tab: 'active' | 'archived'
      expanded: string
      detail: string
      statuses: Shaped<Record<string, SessionStatus>>
      archivedShown: number
      // 各分区已展开显示的条数
      sectionShown: Shaped<Record<string, number>>
      sections: Shaped<SidebarSection[]>
      // 折叠起来的分区 id，各会话共用（存在 $.store）
      collapsed: Shaped<string[]>
      editing: Shaped<Editing>
      query: string
      unavailable: boolean
    }
  }
}
