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
  name?: string
  groupName?: string
}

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
      statuses: Shaped<Record<string, SessionStatus>>
      archivedShown: number
      idleShown: number
      query: string
    }
  }
}
