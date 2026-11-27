// 高亮框的种类。依据：信号原则（标题、加粗、框选让被标出的部分记得更牢，g≈0.53），
// 但只对被标出的那部分有效，所以种类少、一屏最多一两个（docs 里的 R2、R3）。

export type CalloutKind = 'summary' | 'key' | 'decide' | 'warn' | 'ok'

export type CalloutStyle = {
  label: string
  icon: string
  // 主题色键，跟随用户的明暗主题。
  color: 'suggestion' | 'claude' | 'permission' | 'warning' | 'success'
}

export const CALLOUTS: Record<CalloutKind, CalloutStyle> = {
  summary: { label: '要点', icon: '◆', color: 'suggestion' },
  key: { label: '重点', icon: '★', color: 'claude' },
  decide: { label: '需要你决定', icon: '?', color: 'permission' },
  warn: { label: '注意', icon: '⚠', color: 'warning' },
  ok: { label: '已核实', icon: '✓', color: 'success' },
}

// 信息串写法：```callout <种类> [自定义标题]。种类写错时退回「重点」，标题照用。
export function parseCalloutInfo(info: string): { kind: CalloutKind; title?: string } {
  const [first = '', ...rest] = info.split(/\s+/).filter(Boolean)
  if (Object.hasOwn(CALLOUTS, first)) {
    return { kind: first as CalloutKind, title: rest.join(' ') || undefined }
  }
  return { kind: 'key', title: info.trim() || undefined }
}
