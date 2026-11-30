// 进展面板选中的起点：你某条消息在记录里的 uuid；null 表示跟着你最近一条走。
export type SinceId = string | null

// 面板里和默认展开状态相反的区块（消息列表、同步块、某一轮）。
export type ToggledKeys = string[]

declare module 'claude-code' {
  interface PluginState {
    'sync': { since: Shaped<SinceId>; rev: Shaped<number>; toggled: Shaped<ToggledKeys> }
  }
}
