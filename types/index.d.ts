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
  // 仅运行中的会话会去取；取不到（空闲、启动中）时为 undefined
  context?: ContextUsage
}

export type BoardMeta = {
  fetchedAt: number
  error?: string
  // 退回限量读取时的说明
  note?: string
}

declare module 'claude-code' {
  interface PluginState {
    'session-board': {
      sessions: Shaped<SessionRow[]>
      meta: Shaped<BoardMeta>
      archivedOpen: boolean
      archivedShown: number
    }
  }
}
