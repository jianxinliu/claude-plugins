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
  // 运行中的会话每次刷新都取；取不到（空闲、启动中）时沿用上次的读数
  context?: ContextUsage
  // 读数的时间（毫秒）
  contextAt?: number
  // true：本次没取到，显示的是上次的读数
  isContextStale?: boolean
}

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
      archivedOpen: boolean
      archivedShown: number
      idleShown: number
      query: string
    }
  }
}
