// 进展面板选中的起点：你某条消息在记录里的 uuid；null 表示跟着你最近一条走。
export type SinceId = string | null

declare module 'claude-code' {
  interface PluginState {
    'sync': { since: Shaped<SinceId>; rev: Shaped<number> }
  }
}
