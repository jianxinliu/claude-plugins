// 展开着的 ```details 块，元素是「消息 id:块序号」。
export type ExpandedIds = string[]

declare module 'claude-code' {
  interface PluginState {
    'lucid': { expanded: Shaped<ExpandedIds> }
  }
}
