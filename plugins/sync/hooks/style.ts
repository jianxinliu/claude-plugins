import type { SyncKind } from './parse'

// 同步块每栏的图标和主题色。「偏离」「未核实」最需要读者停下来看，用醒目的颜色。
export const SYNC_STYLE: Record<SyncKind, { icon: string; color: 'claude' | 'suggestion' | 'warning' | 'permission' }> = {
  决定: { icon: '◆', color: 'claude' },
  假设: { icon: '◇', color: 'suggestion' },
  未核实: { icon: '?', color: 'warning' },
  偏离: { icon: '↯', color: 'permission' },
}
