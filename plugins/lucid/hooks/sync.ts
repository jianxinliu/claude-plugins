// 同步块：回复末尾的 ```sync，单独列出读者容易漏掉的四类信息。
// 正文里这些内容常被埋在段落中间，读的人扫一眼回复就会错过；单独成框，扫一眼就能看到。
// 每行以「栏名：」开头；没有栏名的行接到上一条后面，方便模型写长句时换行。

export const SYNC_KINDS = ['决定', '假设', '未核实', '偏离'] as const
export type SyncKind = (typeof SYNC_KINDS)[number]
export type SyncItems = Record<SyncKind, string[]>

// 主题色键。「未核实」「偏离」最需要读者停下来看，用醒目的颜色。
export const SYNC_STYLE: Record<SyncKind, { icon: string; color: 'claude' | 'suggestion' | 'warning' | 'permission' }> = {
  决定: { icon: '◆', color: 'claude' },
  假设: { icon: '◇', color: 'suggestion' },
  未核实: { icon: '?', color: 'warning' },
  偏离: { icon: '↯', color: 'permission' },
}

// 栏名前可以有列表符号或编号，栏名可以加粗，栏名和冒号之间可以有括号说明：
// 「- **决定**：…」「1. 决定（本轮）：…」都认。
const LINE = /^(?:[-*+]|\d+[.)、])?\s*(?:\*\*|__)?(决定|假设|未核实|偏离)(?:\*\*|__)?\s*(?:[（(][^）)]*[）)])?\s*(?:\*\*|__)?[：:]\s*(?:\*\*|__)?\s*(.*)$/
// 占位：「无」「暂无。」「没有（本轮都验证过）」这类，不算一条。
const PLACEHOLDER = /^(无|没有|暂无|—|-)\s*[。.！!]?\s*([（(].*[）)])?\s*[。.]?$/

// 「偏离：**无**」开头的 ** 被栏名匹配吃掉了，剩下结尾落单的 **，去掉它。
function dropDanglingBold(text: string): string {
  const marks = text.match(/\*\*/g)?.length ?? 0
  return marks % 2 === 1 ? text.replace(/\*\*\s*$/, '').trim() : text
}

export function parseSync(body: string): SyncItems {
  const items: SyncItems = { 决定: [], 假设: [], 未核实: [], 偏离: [] }
  let last: { kind: SyncKind; index: number } | undefined
  for (const raw of body.split('\n')) {
    const line = raw.trim()
    if (line === '') continue
    const m = LINE.exec(line)
    if (m) {
      const kind = m[1] as SyncKind
      const text = dropDanglingBold((m[2] ?? '').trim())
      // 「无」「没有」这类占位不算一条：模型有时会把空栏也写出来。
      if (text === '' || PLACEHOLDER.test(text)) {
        last = undefined
        continue
      }
      items[kind].push(text)
      last = { kind, index: items[kind].length - 1 }
    } else if (last) {
      items[last.kind][last.index] += ` ${line}`
    }
  }
  return items
}

export function isSyncEmpty(items: SyncItems): boolean {
  return SYNC_KINDS.every(k => items[k].length === 0)
}

// 块里有文字、却一条栏名都没认出来：多半是模型换了写法。这时不能当空块吞掉，要把原文显示出来。
export function hasUnparsedText(body: string): boolean {
  return body.split('\n').some(raw => {
    const line = raw.trim()
    return line !== '' && !LINE.test(line)
  })
}
