// 展开着的 ```details 块，元素是「消息 id:块序号」。
export type ExpandedIds = string[]

// 「看大图」面板里正在看的图：svg 是点按钮时那张图的原文，scale 是相对「适应面板宽度」的倍数。
export type Viewer = { svg: string; alt: string; title: string; scale: number }

declare module 'claude-code' {
  interface PluginState {
    'lucid': { expanded: Shaped<ExpandedIds>; viewer: Shaped<Viewer> }
  }
}
