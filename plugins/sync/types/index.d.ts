// 进展面板里展开着的区块：最新一轮的细节（now）、更早的某一轮（turn:<uuid>）。
export type ToggledKeys = string[]

declare module 'claude-code' {
  interface PluginState {
    'sync': { rev: Shaped<number>; toggled: Shaped<ToggledKeys> }
  }
}
